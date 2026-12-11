import { PcmResampler } from "./pcmResampler";

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

const PRE_ROLL_CAPACITY = 4_000;

class PcmCaptureProcessor extends AudioWorkletProcessor {
  private readonly resampler = new PcmResampler(sampleRate);
  private readonly preRoll = new Float32Array(PRE_ROLL_CAPACITY);
  private preRollWrite = 0;
  private preRollLength = 0;
  private chunk = new Float32Array(8_000);
  private length = 0;
  private recording = false;
  private flushed = false;
  private samples = 0;
  private levelSamples = 0;
  private levelEnergy = 0;
  private level = 0;
  private readonly meterOnly: boolean;

  constructor(options?: { readonly processorOptions?: { readonly meterOnly?: boolean } }) {
    super();
    this.meterOnly = options?.processorOptions?.meterOnly === true;
    this.port.onmessage = ({ data }) => {
      if (data === "start") {
        this.recording = true;
        if (!this.meterOnly) this.flushPreRoll();
      }
      if (data === "stop") {
        this.recording = false;
        this.preRollWrite = 0;
        this.preRollLength = 0;
        if (!this.meterOnly && !this.flushed) this.append(this.resampler.flush());
        this.flushed = true;
        if (this.length) this.publish();
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
        this.port.postMessage("stopped");
      }
    };
  }

  private appendPreRoll(pcm: Float32Array) {
    for (const sample of pcm) {
      this.preRoll[this.preRollWrite] = sample;
      this.preRollWrite = (this.preRollWrite + 1) % PRE_ROLL_CAPACITY;
      if (this.preRollLength < PRE_ROLL_CAPACITY) this.preRollLength++;
    }
  }

  private flushPreRoll() {
    if (this.preRollLength === 0) return;
    const start = (this.preRollWrite - this.preRollLength + PRE_ROLL_CAPACITY) % PRE_ROLL_CAPACITY;
    const first = Math.min(this.preRollLength, PRE_ROLL_CAPACITY - start);
    this.append(this.preRoll.subarray(start, start + first));
    if (first < this.preRollLength) {
      this.append(this.preRoll.subarray(0, this.preRollLength - first));
    }
    this.preRollWrite = 0;
    this.preRollLength = 0;
  }

  private publish() {
    const pcm = this.chunk.slice(0, this.length);
    this.port.postMessage(pcm, [pcm.buffer]);
    this.length = 0;
  }

  private append(pcm: Float32Array) {
    for (const sample of pcm) {
      if (this.samples === 16_000 * 300) {
        this.recording = false;
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
        this.port.postMessage("limit");
        break;
      }
      this.chunk[this.length++] = sample;
      this.samples++;
      if (this.length === this.chunk.length) this.publish();
    }
  }

  process(inputs: Float32Array[][]): boolean {
    const channels = inputs[0];
    if (!channels?.[0]) return true;
    if (!this.recording) {
      if (this.meterOnly || this.flushed) return true;
      const mono = new Float32Array(channels[0].length);
      for (const channel of channels)
        for (let i = 0; i < mono.length; i++) mono[i]! += channel[i]! / channels.length;
      this.appendPreRoll(this.resampler.push(mono));
      return true;
    }
    const mono = new Float32Array(channels[0].length);
    for (const channel of channels)
      for (let i = 0; i < mono.length; i++) mono[i]! += channel[i]! / channels.length;
    // Metering must not wait for the half-second transcription chunks.
    for (const sample of mono) {
      this.levelEnergy += sample * sample;
      this.levelSamples++;
      if (this.levelSamples >= sampleRate / 20) {
        const target = Math.min(1, Math.sqrt(this.levelEnergy / this.levelSamples) * 4);
        // Soften brief peaks without delaying meter updates or transcription.
        const timeConstant = target > this.level ? 0.075 : 0.2;
        const decay = Math.exp(-this.levelSamples / sampleRate / timeConstant);
        this.level = target + (this.level - target) * decay;
        this.port.postMessage(this.level, []);
        this.levelEnergy = 0;
        this.levelSamples = 0;
      }
    }
    if (!this.meterOnly) this.append(this.resampler.push(mono));
    return true;
  }
}

registerProcessor("t3-pcm-capture", PcmCaptureProcessor);
