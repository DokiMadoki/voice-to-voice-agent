/* AudioWorklet processors for 16kHz mic capture and 24kHz gapless playback with instant barge-in flush. */

class MicCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    this.ratio = sampleRate / this.targetRate;
    this.hasPrev = false;
    this.lastSample = 0;
    this.pos = 0;
    this.outChunk = new Int16Array(640); // 40ms at 16kHz
    this.outIndex = 0;
    this.energySum = 0;
  }

  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input || input.length === 0) {
      return true;
    }

    if (!this.hasPrev) {
      this.lastSample = input[0];
      this.hasPrev = true;
    }

    const limit = input.length - 1;
    while (this.pos < limit) {
      let sample;
      if (this.pos < 0) {
        const frac = this.pos + 1;
        sample = this.lastSample + (input[0] - this.lastSample) * frac;
      } else {
        const idx = Math.floor(this.pos);
        const frac = this.pos - idx;
        const s0 = input[idx];
        sample = s0 + (input[idx + 1] - s0) * frac;
      }

      const clamped = Math.max(-1, Math.min(1, sample));
      this.outChunk[this.outIndex++] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
      this.energySum += clamped * clamped;

      if (this.outIndex >= this.outChunk.length) {
        const rms = Math.sqrt(this.energySum / this.outChunk.length);
        const payload = this.outChunk.buffer.slice(0);
        this.port.postMessage({ pcmBuffer: payload, rms }, [payload]);
        this.outIndex = 0;
        this.energySum = 0;
      }

      this.pos += this.ratio;
    }

    this.lastSample = input[limit];
    this.pos -= input.length;

    return true;
  }
}

class PcmPlaybackProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sourceRate = 24000;
    this.step = this.sourceRate / sampleRate;
    this.capacity = Math.ceil(sampleRate * 30); // 30 seconds ring buffer
    this.ring = new Float32Array(this.capacity);
    this.readIdx = 0;
    this.writeIdx = 0;
    this.buffered = 0;
    this.tail = [];
    this.srcPos = 0;
    this.frameCounter = 0;

    this.port.onmessage = (event) => {
      const data = event.data;
      if (!data) return;

      if (data.type === "clear") {
        this.readIdx = 0;
        this.writeIdx = 0;
        this.buffered = 0;
        this.tail = [];
        this.srcPos = 0;
        return;
      }

      if (data.type === "push" && data.buffer) {
        const int16 = new Int16Array(data.buffer);
        this._pushInt16(int16);
      }
    };
  }

  _writeSample(sample) {
    if (this.buffered >= this.capacity) {
      // Drop oldest sample if buffer overflows
      this.readIdx = (this.readIdx + 1) % this.capacity;
      this.buffered -= 1;
    }
    this.ring[this.writeIdx] = sample;
    this.writeIdx = (this.writeIdx + 1) % this.capacity;
    this.buffered += 1;
  }

  _pushInt16(int16) {
    if (int16.length === 0) return;

    if (sampleRate === this.sourceRate) {
      for (let i = 0; i < int16.length; i += 1) {
        this._writeSample(int16[i] / 32768);
      }
      return;
    }

    const combined = new Float32Array(this.tail.length + int16.length);
    for (let i = 0; i < this.tail.length; i += 1) {
      combined[i] = this.tail[i];
    }
    for (let i = 0; i < int16.length; i += 1) {
      combined[this.tail.length + i] = int16[i] / 32768;
    }

    let pos = this.srcPos;
    while (pos + 1 < combined.length) {
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const sample = combined[idx] + (combined[idx + 1] - combined[idx]) * frac;
      this._writeSample(sample);
      pos += this.step;
    }

    const keepFrom = Math.min(Math.floor(pos), combined.length - 1);
    this.tail = [combined[keepFrom]];
    this.srcPos = pos - keepFrom;
  }

  process(_inputs, outputs) {
    const output = outputs[0]?.[0];
    if (!output) return true;

    let energy = 0;
    for (let i = 0; i < output.length; i += 1) {
      if (this.buffered > 0) {
        const sample = this.ring[this.readIdx];
        this.readIdx = (this.readIdx + 1) % this.capacity;
        this.buffered -= 1;
        output[i] = sample;
        energy += sample * sample;
      } else {
        output[i] = 0;
      }
    }

    this.frameCounter += 1;
    if (this.frameCounter >= 4) {
      this.frameCounter = 0;
      const rms = Math.sqrt(energy / output.length);
      this.port.postMessage({ rms, bufferedSamples: this.buffered });
    }

    return true;
  }
}

registerProcessor("mic-capture-processor", MicCaptureProcessor);
registerProcessor("pcm-playback-processor", PcmPlaybackProcessor);
