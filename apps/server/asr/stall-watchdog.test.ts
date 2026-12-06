import test from "node:test"
import assert from "node:assert/strict"
import { AsrStallWatchdog, type StallEvent, type StallKind } from "./stall-watchdog"

test("AsrStallWatchdog: reports mic-stalled once per burst and clears when audio resumes", () => {
  let now = 10_000
  const stalls: StallEvent[] = []
  const recoveries: StallKind[] = []
  const dog = new AsrStallWatchdog({
    micStallMs: 5_000,
    asrStallMs: 10_000,
    now: () => now,
    onStall: (e) => stalls.push(e),
    onRecover: (k) => recoveries.push(k),
  })

  dog.start()
  now += 4_999
  assert.equal(dog.check(), null)

  now += 1
  const event = dog.check()
  assert.equal(event?.kind, "mic-stalled")
  assert.equal(stalls.length, 1)

  // Polling again during the same stall does not spam
  now += 5_000
  assert.equal(dog.check(), null)
  assert.equal(stalls.length, 1)

  // Resuming audio clears the stall and emits recovery
  dog.noteAudioFrame(false)
  assert.deepEqual(recoveries, ["mic-stalled"])
})

test("AsrStallWatchdog: reports asr-stalled only when speech is forwarded with no transcripts", () => {
  let now = 10_000
  const stalls: StallEvent[] = []
  const recoveries: StallKind[] = []
  const dog = new AsrStallWatchdog({
    micStallMs: 12_000,
    asrStallMs: 10_000,
    now: () => now,
    onStall: (e) => stalls.push(e),
    onRecover: (k) => recoveries.push(k),
  })

  dog.start()
  // Silence-only frames should never trigger asr-stalled
  for (let i = 0; i < 6; i++) {
    now += 4_000
    dog.noteAudioFrame(false)
    assert.equal(dog.check(), null)
  }

  // Now forward speech without any transcripts arriving
  now += 1_000
  dog.noteAudioFrame(true)
  now += 5_000
  dog.noteAudioFrame(true)
  assert.equal(dog.check(), null)

  now += 5_000
  dog.noteAudioFrame(true)
  const event = dog.check()
  assert.equal(event?.kind, "asr-stalled")
  assert.equal(stalls.length, 1)

  // Receiving a transcript clears asr-stalled
  dog.noteTranscript()
  assert.deepEqual(recoveries, ["asr-stalled"])
})
