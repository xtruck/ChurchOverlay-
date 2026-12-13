// AudioWorkletProcessor runs on the audio rendering thread, isolated from
// the main renderer thread — it can only communicate back via port
// messages, which is why this file is separate from dashboard.js.
//
// ARCHITECTURE.md section 8.1's canonical format is 16kHz mono PCM16;
// this processor's job stops at handing back raw Float32 blocks (the
// native Web Audio format) tagged with a sequence number — the actual
// Float32 -> Int16 conversion happens in dashboard.js, using the same
// logic as packages/shared/pcm-convert.ts (duplicated there deliberately;
// see that file's comment in dashboard.js for why).
//
// Section 160: processorOptions.channel picks which input channel becomes the
// mono stream ("left" = channel 1, the default and the old behaviour; "right" =
// channel 2; "mix" = their average). With a 2-input USB interface the desk can
// send the voice AUX on one input and the full mix on the other. Same logic as
// pickChannel() in media-audio-out.js (a worklet cannot load that file).
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super()
    this.sequence = 0
    const wanted = options && options.processorOptions && options.processorOptions.channel
    this.channelMode = wanted === "right" || wanted === "mix" ? wanted : "left"
  }

  pick(input) {
    const first = input && input[0]
    if (!first || first.length === 0) return null
    const second = input.length > 1 && input[1] ? input[1] : null
    if (this.channelMode === "right") return (second || first).slice()
    if (this.channelMode === "mix" && second) {
      const out = new Float32Array(first.length)
      for (let i = 0; i < first.length; i++) out[i] = (first[i] + second[i]) * 0.5
      return out
    }
    // .slice() copies out of the audio thread's reused buffer before
    // posting it — without this, the underlying data could be
    // overwritten by the next audio block before the message is read.
    return first.slice()
  }

  process(inputs) {
    const samples = this.pick(inputs[0])
    if (samples) {
      this.port.postMessage({ samples, sequence: this.sequence })
      this.sequence += 1
    }
    return true // returning true keeps this processor alive for the next block
  }
}

registerProcessor("pcm-capture-processor", PcmCaptureProcessor)
