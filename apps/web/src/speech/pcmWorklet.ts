import { MicrophoneSilence } from "@t3tools/client-runtime/voice-input/microphone-silence";

import { PcmResampler } from "./pcmResampler";

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

const NO_INPUT = new Float32Array(128);

class PcmCaptureProcessor extends AudioWorkletProcessor {
  private readonly resampler: PcmResampler;
  // Hex live sets its own chunk size; others get 100 ms at 16 kHz so audio reaches the recognizer sooner.
  private readonly chunk: Float32Array;
  private monoScratch = new Float32Array(128);
  private length = 0;
  private recording = false;
  private flushed = false;
  private levelSamples = 0;
  private levelEnergy = 0;
  private level = 0;
  /** Set for a recording that opens its microphone again, or says so, when no sound comes. */
  private readonly silence: MicrophoneSilence | null;
  private readonly meterOnly: boolean;
  private readonly levelInterval = sampleRate / 20;
  private readonly emitChunk = (pcm: Float32Array, count: number) => {
    this.append(pcm, count);
  };

  constructor(options?: {
    readonly processorOptions?: {
      readonly meterOnly?: boolean;
      readonly chunkSamples?: number;
      readonly targetRate?: number;
      readonly watchSilence?: boolean;
    };
  }) {
    super();
    this.resampler = new PcmResampler(sampleRate, options?.processorOptions?.targetRate);
    const requestedChunk = options?.processorOptions?.chunkSamples;
    this.chunk = new Float32Array(
      typeof requestedChunk === "number" && requestedChunk >= 320 && requestedChunk <= 16_000
        ? Math.floor(requestedChunk)
        : 1_600,
    );
    this.silence =
      options?.processorOptions?.watchSilence === true ? new MicrophoneSilence(sampleRate) : null;
    this.meterOnly = options?.processorOptions?.meterOnly === true;
    this.port.onmessage = ({ data }) => {
      if (data === "start") this.recording = true;
      if (data === "reopened" || data === "switched" || data === "not-reopened")
        this.silence?.reopened(data !== "not-reopened", data === "switched");
      if (data === "stop") {
        this.recording = false;
        if (!this.meterOnly && !this.flushed) {
          const tail = this.resampler.flush();
          if (tail.length > 0) this.append(tail, tail.length);
        }
        this.flushed = true;
        if (this.length) this.publish();
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
        this.port.postMessage("stopped");
      }
    };
  }

  private publish() {
    const pcm = this.chunk.slice(0, this.length);
    this.port.postMessage(pcm, [pcm.buffer]);
    this.length = 0;
  }

  private append(pcm: Float32Array, count: number) {
    let offset = 0;
    while (offset < count) {
      const space = this.chunk.length - this.length;
      const take = Math.min(space, count - offset);
      this.chunk.set(pcm.subarray(offset, offset + take), this.length);
      this.length += take;
      offset += take;
      if (this.length === this.chunk.length) this.publish();
    }
  }

  process(inputs: Float32Array[][]): boolean {
    if (!this.recording) return true;
    const channels = inputs[0];
    // Without an input, such as while the microphone is opened again, silence keeps the
    // recognizer's stream open and the recording's clock right.
    const firstChannel = channels?.[0] ?? (this.silence ? NO_INPUT : undefined);
    if (!firstChannel) return true;
    const frames = firstChannel.length;
    let mono: Float32Array;
    if (!channels || channels.length <= 1) {
      mono = firstChannel;
    } else {
      if (this.monoScratch.length < frames) this.monoScratch = new Float32Array(frames);
      mono = this.monoScratch.subarray(0, frames);
      mono.fill(0);
      const scale = 1 / channels.length;
      for (let ch = 0; ch < channels.length; ch++) {
        const channel = channels[ch]!;
        for (let i = 0; i < frames; i++) mono[i]! += channel[i]! * scale;
      }
    }
    const event = this.silence?.hear(mono);
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
    if (event) this.port.postMessage(event);
    // Metering must not wait for the transcription chunks.
    for (let i = 0; i < frames; i++) {
      const sample = mono[i]!;
      this.levelEnergy += sample * sample;
      this.levelSamples++;
      if (this.levelSamples >= this.levelInterval) {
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
    if (!this.meterOnly) this.resampler.pushInto(mono, this.emitChunk);
    return true;
  }
}

registerProcessor("t3-pcm-capture", PcmCaptureProcessor);
