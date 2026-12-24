import workletUrl from "../speech/pcmWorklet.ts?worker&url";

const INPUT_SAMPLE_RATE = 16_000;
const PLAYBACK_BUFFER_S = 0.14;
const FADE_OUT_S = 0.025;
const UI_TICK_MS = 75;
const SERVER_POSITION_INTERVAL_MS = 250;

function float32ToPcm16(samples: Float32Array): ArrayBuffer {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    out[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }
  return out.buffer;
}

function base64ToFloat32Pcm16(base64: string): Float32Array {
  const binary = window.atob(base64);
  const byteLength = binary.length - (binary.length % 2);
  const bytes = new Uint8Array(byteLength);
  for (let i = 0; i < byteLength; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const count = byteLength / 2;
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = view.getInt16(i * 2, true) / 0x8000;
  }
  return out;
}

export interface MicStreamer {
  setMuted(muted: boolean): void;
  stop(): void;
}

export async function startMicStreamer(input: {
  readonly onChunk: (pcm16: ArrayBuffer) => void;
  readonly onLevel?: (level: number) => void;
}): Promise<MicStreamer> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });

  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioContext();
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    await ctx.audioWorklet.addModule(workletUrl);
    return captureStream(ctx, stream, input);
  } catch (error) {
    // Never leave the microphone open when any part of the setup fails.
    for (const track of stream.getTracks()) track.stop();
    void ctx?.close();
    throw error;
  }
}

function captureStream(
  ctx: AudioContext,
  stream: MediaStream,
  input: Parameters<typeof startMicStreamer>[0],
): MicStreamer {
  const source = ctx.createMediaStreamSource(stream);
  const worklet = new AudioWorkletNode(ctx, "t3-pcm-capture", {
    numberOfInputs: 1,
    numberOfOutputs: 0,
  });

  let muted = false;
  let stopped = false;
  const silenceChunk = new ArrayBuffer(INPUT_SAMPLE_RATE * 0.1 * 2);

  worklet.port.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (stopped) return;
    if (typeof data === "number") {
      input.onLevel?.(muted ? 0 : data);
      return;
    }
    if (data instanceof Float32Array && data.length > 0) {
      input.onChunk(muted ? silenceChunk : float32ToPcm16(data));
    }
  };

  source.connect(worklet);
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePort has no targetOrigin
  worklet.port.postMessage("start");

  return {
    setMuted(next: boolean) {
      muted = next;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      try {
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePort has no targetOrigin
        worklet.port.postMessage("stop");
      } catch {
        // Ignore if port already closed.
      }
      worklet.disconnect();
      worklet.port.close();
      source.disconnect();
      for (const track of stream.getTracks()) track.stop();
      void ctx.close();
    },
  };
}

interface OutputTrack {
  readonly outputIndex: number;
  readonly gain: GainNode;
  readonly sources: Set<AudioBufferSourceNode>;
  startTime: number | null;
  scheduledEndTime: number;
  endedFromServer: boolean;
  reportedDone: boolean;
  cancelled: boolean;
  lastServerReportAt: number;
}

export class PcmOutputPlayer {
  private readonly ctx: AudioContext;
  private sampleRate: number;
  private readonly tracks = new Map<number, OutputTrack>();
  private readonly onPosition: (outputIndex: number, playedS: number, done: boolean) => void;
  private readonly onPlaybackTick:
    | ((outputIndex: number, playedS: number, done: boolean) => void)
    | undefined;
  private readonly onSpeakingChange: ((speaking: boolean) => void) | undefined;
  private timer: number | null = null;
  private nextStartCursor = 0;
  private speaking = false;
  private disposed = false;

  constructor(input: {
    readonly sampleRate?: number;
    readonly onPosition: (outputIndex: number, playedS: number, done: boolean) => void;
    readonly onPlaybackTick?: (outputIndex: number, playedS: number, done: boolean) => void;
    readonly onSpeakingChange?: (speaking: boolean) => void;
  }) {
    this.sampleRate = input.sampleRate ?? 24_000;
    this.ctx = new AudioContext({ sampleRate: this.sampleRate });
    this.onPosition = input.onPosition;
    this.onPlaybackTick = input.onPlaybackTick;
    this.onSpeakingChange = input.onSpeakingChange;
    this.timer = window.setInterval(() => this.tickPositions(), UI_TICK_MS);
  }

  setSampleRate(sampleRate: number): void {
    if (Number.isFinite(sampleRate) && sampleRate >= 8_000) {
      this.sampleRate = sampleRate;
    }
  }

  async ensureRunning(): Promise<void> {
    if (this.ctx.state === "suspended") {
      await this.ctx.resume();
    }
  }

  private getOrCreateTrack(outputIndex: number): OutputTrack {
    const existing = this.tracks.get(outputIndex);
    if (existing) return existing;
    const gain = this.ctx.createGain();
    gain.connect(this.ctx.destination);
    const track: OutputTrack = {
      outputIndex,
      gain,
      sources: new Set(),
      startTime: null,
      scheduledEndTime: 0,
      endedFromServer: false,
      reportedDone: false,
      cancelled: false,
      lastServerReportAt: 0,
    };
    this.tracks.set(outputIndex, track);
    return track;
  }

  enqueue(outputIndex: number, base64Audio: string): void {
    if (this.disposed || !base64Audio) return;
    const track = this.getOrCreateTrack(outputIndex);
    if (track.cancelled) return;

    const samples = base64ToFloat32Pcm16(base64Audio);
    if (samples.length === 0) return;

    const buffer = this.ctx.createBuffer(1, samples.length, this.sampleRate);
    buffer.getChannelData(0).set(samples);

    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(track.gain);

    const now = this.ctx.currentTime;
    // Buffer only when starting from silence or after an underrun. Applying it to every chunk would
    // insert a gap whenever less than the buffer is queued, which is heard as choppy speech.
    const queuedUntil = Math.max(this.nextStartCursor, track.scheduledEndTime);
    const startAt = queuedUntil > now ? queuedUntil : now + PLAYBACK_BUFFER_S;
    if (track.startTime === null) {
      track.startTime = startAt;
    }
    const endAt = startAt + buffer.duration;
    track.scheduledEndTime = endAt;
    this.nextStartCursor = Math.max(this.nextStartCursor, endAt);

    track.sources.add(source);
    source.onended = () => {
      track.sources.delete(source);
      if (!track.cancelled && track.endedFromServer && track.sources.size === 0) {
        this.finishTrack(track);
      }
      this.syncSpeaking();
    };

    source.start(startAt);
    this.syncSpeaking();
  }

  markEnd(outputIndex: number): void {
    const track = this.tracks.get(outputIndex);
    if (!track || track.cancelled) return;
    track.endedFromServer = true;
    if (track.sources.size === 0) {
      this.finishTrack(track);
    }
  }

  cancel(outputIndex: number): void {
    const track = this.tracks.get(outputIndex);
    if (!track || track.cancelled || track.reportedDone) return;
    track.cancelled = true;
    const now = this.ctx.currentTime;
    const playedS =
      track.startTime === null
        ? 0
        : Math.max(0, Math.min(now + FADE_OUT_S, track.scheduledEndTime) - track.startTime);

    try {
      track.gain.gain.cancelScheduledValues(now);
      track.gain.gain.setValueAtTime(track.gain.gain.value, now);
      track.gain.gain.linearRampToValueAtTime(0, now + FADE_OUT_S);
    } catch {
      // Ignore gain scheduling errors on closed context.
    }

    const stopAt = now + FADE_OUT_S + 0.005;
    for (const source of track.sources) {
      try {
        source.stop(stopAt);
      } catch {
        // Ignore already-stopped nodes.
      }
    }
    track.sources.clear();
    track.reportedDone = true;
    this.nextStartCursor = Math.min(this.nextStartCursor, now);
    const rounded = Number(playedS.toFixed(3));
    this.onPlaybackTick?.(outputIndex, rounded, true);
    this.onPosition(outputIndex, rounded, true);
    this.tracks.delete(outputIndex);
    this.syncSpeaking();
  }

  cancelAll(): void {
    for (const outputIndex of Array.from(this.tracks.keys())) {
      this.cancel(outputIndex);
    }
  }

  private finishTrack(track: OutputTrack): void {
    if (track.reportedDone) return;
    track.reportedDone = true;
    const duration =
      track.startTime === null ? 0 : Math.max(0, track.scheduledEndTime - track.startTime);
    const rounded = Number(duration.toFixed(3));
    this.onPlaybackTick?.(track.outputIndex, rounded, true);
    this.onPosition(track.outputIndex, rounded, true);
    this.tracks.delete(track.outputIndex);
    this.syncSpeaking();
  }

  private tickPositions(): void {
    if (this.disposed) return;
    const now = this.ctx.currentTime;
    const wallNow = performance.now();
    for (const track of this.tracks.values()) {
      if (track.cancelled || track.reportedDone || track.startTime === null) continue;
      if (now < track.startTime) continue;
      const playedS = Math.max(0, Math.min(now, track.scheduledEndTime) - track.startTime);
      const rounded = Number(playedS.toFixed(3));
      this.onPlaybackTick?.(track.outputIndex, rounded, false);
      if (wallNow - track.lastServerReportAt >= SERVER_POSITION_INTERVAL_MS) {
        track.lastServerReportAt = wallNow;
        this.onPosition(track.outputIndex, rounded, false);
      }
    }
  }

  private syncSpeaking(): void {
    const next = Array.from(this.tracks.values()).some((t) => !t.cancelled && t.sources.size > 0);
    if (next !== this.speaking) {
      this.speaking = next;
      this.onSpeakingChange?.(next);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.cancelAll();
    void this.ctx.close();
  }
}
