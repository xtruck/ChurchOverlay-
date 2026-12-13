import test from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import vm from "node:vm"

/**
 * ARCHITECTURE.md section 142.9 — Automated Overlay & Live Output Regression Suite.
 *
 * Executes the real shipped browser scripts (`apps/overlay/public/overlay.js`
 * and `apps/live/public/live.js`) inside a deterministic Node VM DOM harness
 * (zero network, zero external headless browser required) to guard:
 * - `?bg=black` / `?fond=noir` Hall Screen mode
 * - Safe CSS-class `.vc-hl` verse highlighting (never `innerHTML`, XSS-safe)
 * - Stability-gated `/live` congregation caption rendering
 * - Strict read-only invariant (viewer scripts NEVER send WS commands)
 */

const REPO_ROOT = join(__dirname, "..", "..", "..", "..")

class FakeClassList {
  private readonly set = new Set<string>()
  add(...names: string[]): void {
    for (const n of names) if (n) this.set.add(n)
  }
  remove(...names: string[]): void {
    for (const n of names) this.set.delete(n)
  }
  toggle(name: string, force?: boolean): boolean {
    if (force === true) { this.set.add(name); return true }
    if (force === false) { this.set.delete(name); return false }
    if (this.set.has(name)) { this.set.delete(name); return false }
    this.set.add(name)
    return true
  }
  contains(name: string): boolean {
    return this.set.has(name)
  }
}

class FakeNode {
  nodeType: number
  tagName: string
  children: FakeNode[] = []
  private _text = ""
  className = ""
  classList = new FakeClassList()
  dataset: Record<string, string> = {}
  style: Record<string, string> & { setProperty: (k: string, v: string) => void; removeProperty: (k: string) => void }
  attributes = new Map<string, string>()
  listeners = new Map<string, ((ev: unknown) => void)[]>()
  hidden = false
  scrollTop = 0
  scrollHeight = 100
  offsetWidth = 800
  offsetHeight = 200
  clientWidth = 800
  clientHeight = 200
  innerHTMLWrites = 0

  constructor(tagName: string, nodeType = 1) {
    this.tagName = tagName.toUpperCase()
    this.nodeType = nodeType
    const rawStyle: Record<string, string> = {}
    this.style = Object.assign(rawStyle, {
      setProperty: (k: string, v: string) => { rawStyle[k] = v },
      removeProperty: (k: string) => { delete rawStyle[k] },
    })
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text
    return this._text + this.children.map((c) => c.textContent).join("")
  }

  set textContent(val: string) {
    this._text = String(val ?? "")
    this.children = []
  }

  get innerHTML(): string {
    return this.textContent
  }

  set innerHTML(val: string) {
    this.innerHTMLWrites++
    if (val === "") {
      this._text = ""
      this.children = []
    }
  }

  appendChild(child: FakeNode): FakeNode {
    if (child.tagName === "#FRAGMENT") {
      this.children.push(...child.children)
      child.children = []
    } else {
      this.children.push(child)
    }
    return child
  }

  removeChild(child: FakeNode): FakeNode {
    const idx = this.children.indexOf(child)
    if (idx >= 0) this.children.splice(idx, 1)
    return child
  }

  get firstChild(): FakeNode | null {
    return this.children[0] ?? null
  }

  replaceChildren(...nodes: FakeNode[]): void {
    this._text = ""
    this.children = []
    for (const n of nodes) this.appendChild(n)
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value))
    if (name === "class") {
      this.className = String(value)
      for (const cls of this.className.split(/\s+/)) this.classList.add(cls)
    }
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name)
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(fn)
    this.listeners.set(type, list)
  }

  querySelectorAll(selector: string): FakeNode[] {
    const cls = selector.startsWith(".") ? selector.slice(1) : null
    const found: FakeNode[] = []
    const walk = (node: FakeNode) => {
      for (const child of node.children) {
        if (cls && (child.className.split(/\s+/).includes(cls) || child.classList.contains(cls))) {
          found.push(child)
        }
        walk(child)
      }
    }
    walk(this)
    return found
  }

  getBoundingClientRect(): { width: number; height: number; top: number; left: number; right: number; bottom: number } {
    return { width: 800, height: 200, top: 0, left: 0, right: 800, bottom: 200 }
  }
  play(): Promise<void> { return Promise.resolve() }
  pause(): void {}
  load(): void {}
  currentTime = 0
  paused = true
  src = ""
}

type FakeWsInstance = {
  url: string
  protocols: unknown
  sent: unknown[]
  onopen: (() => void) | null
  onmessage: ((ev: { data: string }) => void) | null
  onclose: (() => void) | null
  listeners: Map<string, ((ev: unknown) => void)[]>
  emitMessage: (msg: unknown) => void
}

function createBrowserSandbox(search: string, hash: string, elementIds: readonly string[]) {
  const elements = new Map<string, FakeNode>()
  for (const id of elementIds) elements.set(id, new FakeNode("div"))
  const docEl = new FakeNode("html")
  const body = new FakeNode("body")
  const sockets: FakeWsInstance[] = []

  class FakeWebSocket {
    url: string
    protocols: unknown
    sent: unknown[] = []
    onopen: (() => void) | null = null
    onmessage: ((ev: { data: string }) => void) | null = null
    onclose: (() => void) | null = null
    listeners = new Map<string, ((ev: unknown) => void)[]>()
    readyState = 1

    constructor(url: string, protocols?: unknown) {
      this.url = url
      this.protocols = protocols
      sockets.push(this)
    }
    send(data: unknown): void {
      this.sent.push(data)
    }
    close(): void {}
    addEventListener(type: string, fn: (ev: unknown) => void): void {
      const list = this.listeners.get(type) ?? []
      list.push(fn)
      this.listeners.set(type, list)
    }
    emitMessage(msg: unknown): void {
      const ev = { data: JSON.stringify(msg) }
      this.onmessage?.(ev)
      for (const fn of this.listeners.get("message") ?? []) fn(ev)
    }
  }

  const document = {
    documentElement: docEl,
    body,
    getElementById: (id: string) => {
      let el = elements.get(id)
      if (!el) {
        el = new FakeNode("div")
        elements.set(id, el)
      }
      return el
    },
    createElement: (tag: string) => new FakeNode(tag),
    createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
    createTextNode: (text: string) => {
      const n = new FakeNode("#text", 3)
      n.textContent = text
      return n
    },
    createDocumentFragment: () => new FakeNode("#fragment", 11),
    addEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
    fonts: { ready: Promise.resolve() },
  }

  const storage = new Map<string, string>()
  const windowObj = {
    location: { search, hash, port: "8787", hostname: "127.0.0.1", protocol: "http:", origin: "http://127.0.0.1:8788" },
    innerWidth: 1920,
    innerHeight: 1080,
    addEventListener: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    getComputedStyle: () => ({ fontSize: "48px", lineHeight: "60px", paddingLeft: "0px", paddingRight: "0px" }),
    requestAnimationFrame: (cb: () => void) => { cb(); return 1 },
    cancelAnimationFrame: () => {},
    document,
    WebSocket: FakeWebSocket,
    URLSearchParams,
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
    },
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    console: { log: () => {}, warn: () => {}, error: () => {} },
  }

  return { windowObj, document, elements, sockets }
}

test("overlay.js regression: supports ?bg=black, highlights excerpt safely via CSS class, and stays strictly read-only", async () => {
  const motionSource = await readFile(join(REPO_ROOT, "apps", "overlay", "public", "verse-motion.js"), "utf8")
  const source = await readFile(join(REPO_ROOT, "apps", "overlay", "public", "overlay.js"), "utf8")
  const { windowObj, document, elements, sockets } = createBrowserSandbox(
    "?wsPort=8787&bg=black",
    "#token=viewer-secret",
    [
      "stage", "verse-card", "verse-reference", "verse-text", "verse-secondary",
      "verse-meta", "verse-card-accent", "media-stage", "media-img", "media-video",
      "media-audio", "poster-layer", "poster-img", "definition-card", "definition-term",
      "definition-text", "announcement-card", "announcement-title", "announcement-body",
      "canvas-card", "canvas-body", "brand-logo", "brand-name", "brand-group",
    ]
  )

  const context = vm.createContext({
    window: windowObj,
    self: windowObj,
    document,
    navigator: { language: "en-US" },
    WebSocket: windowObj.WebSocket,
    URLSearchParams,
    localStorage: windowObj.localStorage,
    setTimeout: windowObj.setTimeout,
    clearTimeout: windowObj.clearTimeout,
    setInterval: windowObj.setInterval,
    clearInterval: windowObj.clearInterval,
    requestAnimationFrame: windowObj.requestAnimationFrame,
    cancelAnimationFrame: windowObj.cancelAnimationFrame,
    getComputedStyle: windowObj.getComputedStyle,
    console: windowObj.console,
    Math,
    Date,
    performance: { now: () => Date.now() },
    JSON,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    RegExp,
    parseFloat,
    parseInt,
    isFinite,
  })

  vm.runInContext(motionSource, context)
  vm.runInContext(source, context)

  assert.equal(document.documentElement.classList.contains("bg-black"), true, "?bg=black sets html.bg-black")
  assert.equal(sockets.length, 1)
  assert.deepEqual(Array.from(sockets[0]?.protocols as Iterable<string>), ["viewer-secret"], "authenticates via Sec-WebSocket-Protocol")
  assert.equal(sockets[0]?.sent.length, 0, "overlay must never send outbound application commands")

  sockets[0]?.emitMessage({
    id: "01OV",
    type: "verse:show",
    timestamp: Date.now(),
    payload: {
      reference: { book: "john", chapter: 3, verse: 16 },
      text: "Car Dieu a tant aimé <script>alert(1)</script> le monde.",
      translation: "ls1910",
      source: "offline-bundled",
      highlight: "tant aimé",
    },
  })

  const verseTextEl = elements.get("verse-text")!
  const highlighted = verseTextEl.querySelectorAll(".vc-hl")
  assert.ok(highlighted.length >= 2, "highlighted excerpt words get .vc-hl class")
  assert.equal(highlighted.map((n) => n.textContent.trim()).join(" "), "tant aimé")
  assert.equal(verseTextEl.innerHTMLWrites, 0, "verse text must never be written through innerHTML")
  assert.equal(sockets[0]?.sent.length, 0, "overlay stays read-only after verse:show")
})

test("overlay.js regression (section 152): a verse read inside an announced range shows the span and its own number", async () => {
  const motionSource = await readFile(join(REPO_ROOT, "apps", "overlay", "public", "verse-motion.js"), "utf8")
  const source = await readFile(join(REPO_ROOT, "apps", "overlay", "public", "overlay.js"), "utf8")
  const { windowObj, document, elements, sockets } = createBrowserSandbox(
    "?wsPort=8787&bg=black",
    "#token=viewer-secret",
    [
      "stage", "verse-card", "verse-reference", "verse-text", "verse-secondary",
      "verse-meta", "verse-card-accent", "media-stage", "media-img", "media-video",
      "media-audio", "poster-layer", "poster-img", "definition-card", "definition-term",
      "definition-text", "announcement-card", "announcement-title", "announcement-body",
      "canvas-card", "canvas-body", "brand-logo", "brand-name", "brand-group",
    ]
  )

  const context = vm.createContext({
    window: windowObj,
    self: windowObj,
    document,
    navigator: { language: "en-US" },
    WebSocket: windowObj.WebSocket,
    URLSearchParams,
    localStorage: windowObj.localStorage,
    setTimeout: windowObj.setTimeout,
    clearTimeout: windowObj.clearTimeout,
    setInterval: windowObj.setInterval,
    clearInterval: windowObj.clearInterval,
    requestAnimationFrame: windowObj.requestAnimationFrame,
    cancelAnimationFrame: windowObj.cancelAnimationFrame,
    getComputedStyle: windowObj.getComputedStyle,
    console: windowObj.console,
    Math,
    Date,
    performance: { now: () => Date.now() },
    JSON,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    RegExp,
    parseFloat,
    parseInt,
    isFinite,
  })

  vm.runInContext(motionSource, context)
  vm.runInContext(source, context)

  sockets[0]?.emitMessage({
    id: "01OW",
    type: "verse:show",
    timestamp: Date.now(),
    payload: {
      reference: { book: "psalm", chapter: 23, verse: 2 },
      readingRange: { start: 1, end: 6 },
      text: "[2] Il me fait reposer dans de verts pâturages.",
      translation: "ls1910",
      source: "offline-bundled",
    },
  })
  assert.match(elements.get("verse-reference")!.textContent, /23:1-6/)
  assert.match(elements.get("verse-text")!.textContent.replace(/\s+/g, " "), /\[2\] Il me fait reposer/)
})

test("live.js regression: renders stability-gated captions and verse hero while staying strictly read-only", async () => {
  const source = await readFile(join(REPO_ROOT, "apps", "live", "public", "live.js"), "utf8")
  const { windowObj, document, elements, sockets } = createBrowserSandbox(
    "?wsPort=8787",
    "#token=live-viewer-token",
    [
      "live-reference", "live-text", "live-verse-card", "btn-save-verse",
      "btn-copy-verse", "btn-export-notes", "saved-verses-list", "saved-count",
      "live-toast", "translation-select", "live-status",
      "live-captions-box", "live-captions-sealed", "live-captions-tail", "btn-toggle-captions",
    ]
  )

  const context = vm.createContext({
    window: windowObj,
    self: windowObj,
    document,
    navigator: { language: "en-US" },
    WebSocket: windowObj.WebSocket,
    URLSearchParams,
    localStorage: windowObj.localStorage,
    setTimeout: windowObj.setTimeout,
    clearTimeout: windowObj.clearTimeout,
    console: windowObj.console,
    Date,
    JSON,
    Number,
    String,
    Array,
    Object,
    Math,
  })

  vm.runInContext(source, context)

  assert.equal(sockets.length, 1)
  assert.deepEqual(Array.from(sockets[0]?.protocols as Iterable<string>), ["live-viewer-token"])

  sockets[0]?.emitMessage({
    id: "01P1",
    type: "transcript:partial",
    timestamp: Date.now(),
    payload: { text: "L'Éternel est mon berger" },
  })
  const tailEl = elements.get("live-captions-tail")!
  assert.ok(tailEl.textContent.includes("L'Éternel est mon"))
  assert.equal(tailEl.querySelectorAll(".tail-unstable").length, 1)

  sockets[0]?.emitMessage({
    id: "01F1",
    type: "transcript:final",
    timestamp: Date.now(),
    payload: { text: "L'Éternel est mon berger, je ne manquerai de rien." },
  })
  const sealedEl = elements.get("live-captions-sealed")!
  assert.equal(sealedEl.children.length, 1)
  assert.equal(sealedEl.children[0]?.textContent, "L'Éternel est mon berger, je ne manquerai de rien.")
  assert.equal(tailEl.textContent, "")
  assert.equal(sockets[0]?.sent.length, 0, "live congregation page stays strictly read-only")
})
