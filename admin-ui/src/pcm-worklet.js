/* global AudioWorkletProcessor, registerProcessor, sampleRate */
// Microphone -> 16 kHz mono PCM16 (what the server expects for dictation). Each output sample is the mean of the input
// samples it covers (a box filter, enough for speech) and the audio leaves in blocks of 1600 samples (100 ms).
const TARGET = 16000;
const BLOCK = 1600;

class PcmDownsampler extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / TARGET;
    this.pos = 0;
    this.sum = 0;
    this.count = 0;
    this.out = new Int16Array(BLOCK);
    this.filled = 0;
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (let i = 0; i < channel.length; i++) {
      this.sum += channel[i];
      this.count++;
      this.pos += 1;
      if (this.pos < this.ratio) continue;
      this.pos -= this.ratio;
      const v = Math.max(-1, Math.min(1, this.sum / this.count));
      this.out[this.filled++] = v < 0 ? v * 0x8000 : v * 0x7fff;
      this.sum = 0;
      this.count = 0;
      if (this.filled === BLOCK) {
        this.port.postMessage(this.out.buffer.slice(0));
        this.filled = 0;
      }
    }
    return true;
  }
}
registerProcessor('praxon-pcm', PcmDownsampler);
