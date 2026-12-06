import { test } from "node:test"
import assert from "node:assert/strict"
import { closePromptCopy, shouldPromptBeforeClose } from "./close-guard"

test("shouldPromptBeforeClose: prompts only when mic is running and close is not already confirmed", () => {
  assert.equal(shouldPromptBeforeClose({ micRunning: false, forceQuit: false }), false)
  assert.equal(shouldPromptBeforeClose({ micRunning: true, forceQuit: false }), true)
  assert.equal(shouldPromptBeforeClose({ micRunning: true, forceQuit: true }), false)
  assert.equal(shouldPromptBeforeClose({ micRunning: false, forceQuit: true }), false)
})

test("closePromptCopy: provides non-empty localized copy in EN and FR", () => {
  const en = closePromptCopy("en")
  const fr = closePromptCopy("fr")
  assert.ok(en.message.length > 0 && en.cancelLabel !== en.quitLabel)
  assert.ok(fr.message.length > 0 && fr.cancelLabel !== fr.quitLabel)
  assert.notEqual(en.message, fr.message)
})
