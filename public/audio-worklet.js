class PCM16Downsampler extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 24000;
    this.inRate = sampleRate;
    this.ratio = this.inRate / this.targetRate;
    this.floatBuffer = [];
    this.targetChunk = 2400; // 100ms @24k
  }

  downsampleLinear(input) {
    if (this.inRate === this.targetRate) return input;
    const newLen = Math.floor(input.length / this.ratio);
    const out = new Float32Array(newLen);
    for (let i = 0; i < newLen; i++) {
      const pos = i * this.ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = input[idx] ?? 0;
      const s1 = input[idx + 1] ?? s0;
      out[i] = s0 + (s1 - s0) * frac;
    }
    return out;
  }

  floatToPCM16(float32) {
    const out = new Int16Array(float32.length);
    for (let i = 0; i < float32.length; i++) {
      let s = Math.max(-1, Math.min(1, float32[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;

    const mono = input[0];
    const down = this.downsampleLinear(mono);

    for (let i = 0; i < down.length; i++) this.floatBuffer.push(down[i]);

    while (this.floatBuffer.length >= this.targetChunk) {
      const chunk = this.floatBuffer.splice(0, this.targetChunk);
      const f32 = Float32Array.from(chunk);
      const pcm16 = this.floatToPCM16(f32);
      this.port.postMessage(pcm16.buffer, [pcm16.buffer]);
    }
    return true;
  }
}

registerProcessor("pcm16-downsampler", PCM16Downsampler);

