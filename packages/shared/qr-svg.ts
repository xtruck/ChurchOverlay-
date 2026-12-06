/**
 * ARCHITECTURE.md section 142.4 — Pure-TypeScript QR Code SVG Generator.
 *
 * Implements standard ISO/IEC 18004 Byte-mode QR encoding (Error Correction
 * Level L, Versions 1–10, up to 271 UTF-8 bytes) with zero external
 * dependencies and zero third-party image requests, so the dashboard can
 * display scannable QR codes for `/live` and `/remote` LAN URLs offline.
 */

type VersionSpec = {
  readonly version: number
  readonly size: number
  readonly dataCodewords: number
  readonly ecCodewordsPerBlock: number
  readonly numBlocks: number
  readonly alignment: readonly number[]
}

// Level-L specifications for QR Versions 1..10 (ISO/IEC 18004 Table 9)
// Note: Versions 1..5 use single block; 6..10 use equal-sized blocks (2 or 4).
const VERSION_SPECS: readonly VersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 19, ecCodewordsPerBlock: 7, numBlocks: 1, alignment: [] },
  { version: 2, size: 25, dataCodewords: 34, ecCodewordsPerBlock: 10, numBlocks: 1, alignment: [6, 18] },
  { version: 3, size: 29, dataCodewords: 55, ecCodewordsPerBlock: 15, numBlocks: 1, alignment: [6, 22] },
  { version: 4, size: 33, dataCodewords: 80, ecCodewordsPerBlock: 20, numBlocks: 1, alignment: [6, 26] },
  { version: 5, size: 37, dataCodewords: 108, ecCodewordsPerBlock: 26, numBlocks: 1, alignment: [6, 30] },
  { version: 6, size: 41, dataCodewords: 136, ecCodewordsPerBlock: 18, numBlocks: 2, alignment: [6, 34] },
  { version: 7, size: 45, dataCodewords: 156, ecCodewordsPerBlock: 20, numBlocks: 2, alignment: [6, 22, 38] },
  { version: 8, size: 49, dataCodewords: 194, ecCodewordsPerBlock: 24, numBlocks: 2, alignment: [6, 24, 42] },
  { version: 9, size: 53, dataCodewords: 232, ecCodewordsPerBlock: 30, numBlocks: 2, alignment: [6, 26, 46] },
  { version: 10, size: 57, dataCodewords: 274, ecCodewordsPerBlock: 18, numBlocks: 4, alignment: [6, 28, 50] },
]

// GF(256) with primitive polynomial 0x11d
const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255] as number
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[(GF_LOG[a] as number) + (GF_LOG[b] as number)] as number
}

function reedSolomonGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i] as number
    for (let j = 0; j < poly.length; j++) {
      next[j] = (next[j] as number) ^ (poly[j] as number)
      next[j + 1] = (next[j + 1] as number) ^ gfMul(poly[j] as number, root)
    }
    poly = next
  }
  return poly
}

function reedSolomonRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = reedSolomonGenerator(ecCount)
  const rem = new Uint8Array(ecCount)
  for (const byte of data) {
    const factor = byte ^ (rem[0] as number)
    rem.copyWithin(0, 1)
    rem[ecCount - 1] = 0
    for (let i = 0; i < ecCount; i++) {
      rem[i] = (rem[i] as number) ^ gfMul(gen[i + 1] as number, factor)
    }
  }
  return rem
}

function selectVersion(byteLength: number): VersionSpec {
  for (const spec of VERSION_SPECS) {
    const countBits = spec.version <= 9 ? 8 : 16
    const overheadBits = 4 + countBits
    const capacityBytes = Math.floor((spec.dataCodewords * 8 - overheadBits) / 8)
    if (byteLength <= capacityBytes) return spec
  }
  throw new Error(`QR payload too long (${byteLength} bytes; max 271 bytes).`)
}

function encodeDataCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const bits: number[] = []
  const pushBits = (val: number, count: number) => {
    for (let i = count - 1; i >= 0; i--) bits.push((val >>> i) & 1)
  }

  // Byte mode indicator (0100)
  pushBits(0b0100, 4)
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16)
  for (const b of bytes) pushBits(b, 8)

  const totalDataBits = spec.dataCodewords * 8
  const terminator = Math.min(4, totalDataBits - bits.length)
  pushBits(0, terminator)
  while (bits.length % 8 !== 0) bits.push(0)

  const out = new Uint8Array(spec.dataCodewords)
  let byteIdx = 0
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0
    for (let j = 0; j < 8; j++) val = (val << 1) | (bits[i + j] as number)
    out[byteIdx++] = val
  }
  const padBytes = [0xec, 0x11]
  let padIdx = 0
  while (byteIdx < spec.dataCodewords) {
    out[byteIdx++] = padBytes[padIdx++ % 2] as number
  }
  return out
}

function buildFinalCodewords(data: Uint8Array, spec: VersionSpec): Uint8Array {
  // Split into blocks (version 10 has 2 blocks of 68 and 2 blocks of 69; others divide evenly)
  const shortLen = Math.floor(spec.dataCodewords / spec.numBlocks)
  const numLong = spec.dataCodewords % spec.numBlocks
  const numShort = spec.numBlocks - numLong

  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  let offset = 0
  for (let b = 0; b < spec.numBlocks; b++) {
    const len = b < numShort ? shortLen : shortLen + 1
    const block = data.subarray(offset, offset + len)
    offset += len
    dataBlocks.push(block)
    ecBlocks.push(reedSolomonRemainder(block, spec.ecCodewordsPerBlock))
  }

  const maxDataLen = shortLen + (numLong > 0 ? 1 : 0)
  const totalLen = spec.dataCodewords + spec.numBlocks * spec.ecCodewordsPerBlock
  const result = new Uint8Array(totalLen)
  let outIdx = 0
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) result[outIdx++] = block[i] as number
    }
  }
  for (let i = 0; i < spec.ecCodewordsPerBlock; i++) {
    for (const ec of ecBlocks) {
      result[outIdx++] = ec[i] as number
    }
  }
  return result
}

function formatBits(mask: number): number {
  // ECC Level L = 01
  const data = (0b01 << 3) | (mask & 0b111)
  let rem = data << 10
  const poly = 0b10100110111
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= poly << (i - 10)
  }
  return ((data << 10) | rem) ^ 0b101010000010010
}

function versionBits(version: number): number {
  let rem = version << 12
  const poly = 0b1111100100101
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= poly << (i - 12)
  }
  return (version << 12) | rem
}

export function encodeQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text)
  const spec = selectVersion(bytes.length)
  const data = encodeDataCodewords(bytes, spec)
  const codewords = buildFinalCodewords(data, spec)

  const n = spec.size
  const modules: boolean[][] = Array.from({ length: n }, () => new Array<boolean>(n).fill(false))
  const isFunc: boolean[][] = Array.from({ length: n }, () => new Array<boolean>(n).fill(false))

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= n || c < 0 || c >= n) return
    ;(modules[r] as boolean[])[c] = dark
    ;(isFunc[r] as boolean[])[c] = true
  }

  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr
        const c = left + dc
        if (r < 0 || r >= n || c < 0 || c >= n) continue
        const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const dark =
          inside &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4))
        setFunc(r, c, dark)
      }
    }
  }

  drawFinder(0, 0)
  drawFinder(0, n - 7)
  drawFinder(n - 7, 0)

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setFunc(6, i, i % 2 === 0)
    setFunc(i, 6, i % 2 === 0)
  }

  // Alignment patterns
  for (const r of spec.alignment) {
    for (const c of spec.alignment) {
      if ((r <= 8 && c <= 8) || (r <= 8 && c >= n - 9) || (r >= n - 9 && c <= 8)) continue
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc))
          setFunc(r + dr, c + dc, dist !== 1)
        }
      }
    }
  }

  // Reserve format info + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false)
      setFunc(i, 8, false)
    }
  }
  for (let i = n - 8; i < n; i++) {
    setFunc(8, i, false)
    setFunc(i, 8, false)
  }
  setFunc(n - 8, 8, true)

  // Version info for >= 7
  if (spec.version >= 7) {
    const vBits = versionBits(spec.version)
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) === 1
      const r = Math.floor(i / 3)
      const c = n - 11 + (i % 3)
      setFunc(r, c, bit)
      setFunc(c, r, bit)
    }
  }

  // Place data bits (mask 0: (r + c) % 2 === 0)
  const mask = 0
  let bitIndex = 0
  const totalBits = codewords.length * 8
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    const upward = ((right + 1) & 2) === 0
    for (let vert = 0; vert < n; vert++) {
      const r = upward ? n - 1 - vert : vert
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx
        if ((isFunc[r] as boolean[])[c]) continue
        let dark = false
        if (bitIndex < totalBits) {
          const cw = codewords[bitIndex >>> 3] as number
          dark = ((cw >>> (7 - (bitIndex & 7))) & 1) === 1
          bitIndex++
        }
        if ((r + c) % 2 === 0) dark = !dark
        ;(modules[r] as boolean[])[c] = dark
      }
    }
  }

  // Write format bits
  const fBits = formatBits(mask)
  for (let i = 0; i <= 5; i++) setFunc(8, i, ((fBits >>> (14 - i)) & 1) === 1)
  setFunc(8, 7, ((fBits >>> 8) & 1) === 1)
  setFunc(8, 8, ((fBits >>> 7) & 1) === 1)
  setFunc(7, 8, ((fBits >>> 6) & 1) === 1)
  for (let i = 9; i < 15; i++) setFunc(14 - i, 8, ((fBits >>> (14 - i)) & 1) === 1)

  for (let i = 0; i < 8; i++) setFunc(8, n - 1 - i, ((fBits >>> i) & 1) === 1)
  for (let i = 0; i < 7; i++) setFunc(n - 7 + i, 8, ((fBits >>> (14 - i)) & 1) === 1)

  return modules
}

export function renderQrSvg(text: string, quietZone = 4): string {
  const matrix = encodeQrMatrix(text)
  const size = matrix.length
  const total = size + quietZone * 2
  const parts: string[] = []
  for (let r = 0; r < size; r++) {
    const row = matrix[r] as boolean[]
    for (let c = 0; c < size; c++) {
      if (row[c]) parts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`)
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" role="img" aria-label="QR Code"><rect width="${total}" height="${total}" fill="#ffffff"/><path fill="#000000" d="${parts.join("")}"/></svg>`
}
