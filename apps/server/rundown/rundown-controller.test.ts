import { test } from "node:test"
import assert from "node:assert/strict"
import { RundownController } from "./rundown-controller"
import type { Rundown } from "../../../packages/contracts"

const RUNDOWN: Rundown = {
  id: "01RUNDOWN",
  title: "Sunday Service",
  scenes: [
    { kind: "blank" },
    { kind: "announcement", title: "Welcome", body: "Glad you're here." },
    { kind: "media", mediaCueId: "01MEDIA" },
  ],
}

test("RundownController: load() activates the first scene", () => {
  const controller = new RundownController()
  const state = controller.load(RUNDOWN)
  assert.deepEqual(state, {
    rundownId: "01RUNDOWN",
    cursor: 0,
    scene: { kind: "blank" },
    interrupted: false,
  })
})

test("RundownController: load() with an empty rundown is a no-op", () => {
  const controller = new RundownController()
  const state = controller.load({ id: "01EMPTY", title: "Empty", scenes: [] })
  assert.equal(state, null)
})

test("RundownController: next()/previous() advance the cursor correctly", () => {
  const controller = new RundownController()
  controller.load(RUNDOWN)

  const advanced = controller.next()
  assert.equal(advanced?.cursor, 1)
  assert.deepEqual(advanced?.scene, { kind: "announcement", title: "Welcome", body: "Glad you're here." })

  const back = controller.previous()
  assert.equal(back?.cursor, 0)
  assert.deepEqual(back?.scene, { kind: "blank" })
})

test("RundownController: next() past the last scene is a no-op, cursor unchanged", () => {
  const controller = new RundownController()
  controller.load(RUNDOWN)
  controller.goto(2) // last scene
  assert.equal(controller.next(), null)
  assert.equal(controller.currentState()?.cursor, 2) // unchanged
})

test("RundownController: previous() before the first scene is a no-op, cursor unchanged", () => {
  const controller = new RundownController()
  controller.load(RUNDOWN)
  assert.equal(controller.previous(), null)
  assert.equal(controller.currentState()?.cursor, 0) // unchanged
})

test("RundownController: goto() with an out-of-range index is a no-op, cursor unchanged", () => {
  const controller = new RundownController()
  controller.load(RUNDOWN)
  assert.equal(controller.goto(-1), null)
  assert.equal(controller.goto(99), null)
  assert.equal(controller.currentState()?.cursor, 0)
})

test("RundownController: next()/previous()/goto()/interrupt() with no rundown loaded are all no-ops", () => {
  const controller = new RundownController()
  assert.equal(controller.next(), null)
  assert.equal(controller.previous(), null)
  assert.equal(controller.goto(0), null)
  assert.equal(controller.interrupt(), null)
  assert.equal(controller.resumeFromInterrupt(), null)
  assert.equal(controller.currentState(), null)
})

test("RundownController: loading a new rundown resets the cursor and discards any pause", () => {
  const controller = new RundownController()
  controller.load(RUNDOWN)
  controller.goto(2)
  controller.interrupt() // paused at cursor 2

  const OTHER: Rundown = { id: "01OTHER", title: "Other", scenes: [{ kind: "blank" }] }
  const state = controller.load(OTHER)
  assert.deepEqual(state, { rundownId: "01OTHER", cursor: 0, scene: { kind: "blank" }, interrupted: false })

  // The old pause must not resurrect itself on the new rundown.
  assert.equal(controller.resumeFromInterrupt(), null)
})

test("RundownController: interrupt() pauses the current scene and marks state interrupted", () => {
  const controller = new RundownController()
  controller.load(RUNDOWN)
  controller.next() // cursor 1, announcement scene

  const interrupted = controller.interrupt()
  assert.deepEqual(interrupted, {
    rundownId: "01RUNDOWN",
    cursor: 1,
    scene: { kind: "announcement", title: "Welcome", body: "Glad you're here." },
    interrupted: true,
  })
})

test("RundownController: resumeFromInterrupt() resumes exactly the scene that was paused", () => {
  const controller = new RundownController()
  controller.load(RUNDOWN)
  controller.next() // cursor 1
  controller.interrupt()

  const resumed = controller.resumeFromInterrupt()
  assert.deepEqual(resumed, {
    rundownId: "01RUNDOWN",
    cursor: 1,
    scene: { kind: "announcement", title: "Welcome", body: "Glad you're here." },
    interrupted: false,
  })
})

test("RundownController: resumeFromInterrupt() with nothing paused is a no-op", () => {
  const controller = new RundownController()
  controller.load(RUNDOWN)
  assert.equal(controller.resumeFromInterrupt(), null)
})

test("RundownController: a second interrupt() while already interrupted does not move the pause point", () => {
  const controller = new RundownController()
  controller.load(RUNDOWN)
  controller.next() // cursor 1
  controller.interrupt() // paused at 1

  // A second interrupting verse (e.g. another detection) must not silently
  // re-pause at whatever the cursor happens to be right now — there is no
  // "right now" cursor change between interrupts, but this guards the
  // invariant that the FIRST pause point is the one that gets restored.
  const secondInterrupt = controller.interrupt()
  assert.equal(secondInterrupt?.cursor, 1)
  assert.equal(secondInterrupt?.interrupted, true)

  const resumed = controller.resumeFromInterrupt()
  assert.equal(resumed?.cursor, 1)
})

test("RundownController: an explicit scene navigation during an interrupt discards the pause instead of resuming it", () => {
  const controller = new RundownController()
  controller.load(RUNDOWN)
  controller.next() // cursor 1
  controller.interrupt() // paused at 1

  const navigated = controller.next() // operator explicitly advances during the interrupt
  assert.deepEqual(navigated, {
    rundownId: "01RUNDOWN",
    cursor: 2,
    scene: { kind: "media", mediaCueId: "01MEDIA" },
    interrupted: false,
  })

  // The discarded pause must not resurrect itself later.
  assert.equal(controller.resumeFromInterrupt(), null)
})

test("RundownController: currentState() reflects the active scene without mutating anything", () => {
  const controller = new RundownController()
  controller.load(RUNDOWN)
  controller.next()
  const first = controller.currentState()
  const second = controller.currentState()
  assert.deepEqual(first, second)
  assert.equal(first?.cursor, 1)
})

// ARCHITECTURE.md section 66.7: a cheap regression guard that widening
// RundownScene to a 5th "canvas" member didn't silently break anything in
// a controller that is supposed to be completely content-agnostic — it
// never inspects scene.kind, only tracks cursor/pause position.
test("RundownController: a 'canvas' scene round-trips through load()/next()/goto() exactly like any other kind", () => {
  const canvasScene = {
    kind: "canvas" as const,
    canvas: {
      layers: [
        {
          id: "01LAYER",
          kind: "text" as const,
          x: 10,
          y: 10,
          width: 80,
          height: 20,
          zIndex: 1,
          text: "Welcome",
          fontFamily: "serif" as const,
          fontSizePx: 48,
          color: "#ffffff",
          align: "center" as const,
        },
      ],
    },
  }
  const rundownWithCanvas: Rundown = {
    id: "01RUNDOWN-CANVAS",
    title: "Sunday Service",
    scenes: [{ kind: "blank" }, canvasScene],
  }

  const controller = new RundownController()
  const loaded = controller.load(rundownWithCanvas)
  assert.deepEqual(loaded, { rundownId: "01RUNDOWN-CANVAS", cursor: 0, scene: { kind: "blank" }, interrupted: false })

  const advanced = controller.next()
  assert.deepEqual(advanced, { rundownId: "01RUNDOWN-CANVAS", cursor: 1, scene: canvasScene, interrupted: false })

  const wentBack = controller.goto(0)
  assert.deepEqual(wentBack, { rundownId: "01RUNDOWN-CANVAS", cursor: 0, scene: { kind: "blank" }, interrupted: false })
})

test("RundownController (section 136): restore() keeps the scene list without restoring a live cursor", () => {
  const controller = new RundownController()
  assert.equal(controller.restore(RUNDOWN), true)
  assert.equal(controller.currentState(), null, "nothing is live on screen after restore")
  assert.equal(controller.interrupt(), null, "nothing active to pause")
  assert.equal(controller.previous(), null)
  assert.deepEqual(controller.getRundown(), RUNDOWN)

  // Stepping in with next() activates scene 0.
  const first = controller.next()
  assert.deepEqual(first, { rundownId: "01RUNDOWN", cursor: 0, scene: { kind: "blank" }, interrupted: false })

  // A fresh restore lets goto() jump directly to any scene.
  const controller2 = new RundownController()
  controller2.restore(RUNDOWN)
  const jumped = controller2.goto(1)
  assert.deepEqual(jumped, {
    rundownId: "01RUNDOWN",
    cursor: 1,
    scene: { kind: "announcement", title: "Welcome", body: "Glad you're here." },
    interrupted: false,
  })
})
