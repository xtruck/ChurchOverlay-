import test from "node:test"
import assert from "node:assert/strict"
import { encodeQrMatrix, renderQrSvg } from "./qr-svg"

test("encodeQrMatrix & renderQrSvg: produces valid square QR matrix with finder patterns and safe SVG", () => {
  const url = "http://192.168.1.42:8788/live/?wsPort=8787#token=abc123"
  const matrix = encodeQrMatrix(url)
  assert.equal(matrix.length, matrix[0]?.length)
  assert.ok(matrix.length >= 25 && matrix.length <= 57)

  // Top-left 7x7 finder pattern border is dark
  for (let i = 0; i < 7; i++) {
    assert.equal(matrix[0]?.[i], true)
    assert.equal(matrix[6]?.[i], true)
    assert.equal(matrix[i]?.[0], true)
    assert.equal(matrix[i]?.[6], true)
  }
  // Center 3x3 of top-left finder is dark
  assert.equal(matrix[3]?.[3], true)
  // Separator around top-left finder is light
  assert.equal(matrix[7]?.[0], false)

  const svg = renderQrSvg(url)
  assert.ok(svg.startsWith("<svg "))
  assert.ok(svg.includes('fill="#ffffff"'))
  assert.ok(svg.includes('<path fill="#000000"'))
  assert.equal(svg.includes("<script"), false)
})

test("encodeQrMatrix: rejects payloads exceeding version 10 capacity", () => {
  assert.throws(() => encodeQrMatrix("x".repeat(300)), /too long/)
})
