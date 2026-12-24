import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("../speech/pcmWorklet.ts?worker&url", () => ({ default: "worklet.js" }));

import { PcmOutputPlayer, startMicStreamer } from "./audioLoop";

const starts: number[] = [];
let ctx: FakeContext;

class FakeContext {
  currentTime = 0;
  state = "running";
  destination = {};
  constructor() {
    ctx = this;
  }
  createGain() {
    return { connect() {}, gain: {} };
  }
  createBuffer(_channels: number, length: number, rate: number) {
    return { duration: length / rate, getChannelData: () => new Float32Array(length) };
  }
  createBufferSource() {
    return { connect() {}, start: (at: number) => starts.push(at), stop() {} };
  }
  async close() {}
}

/** 100 ms of silence at 24 kHz. */
const chunk = btoa("\0".repeat(4_800));

describe("PcmOutputPlayer", () => {
  beforeEach(() => {
    starts.length = 0;
    vi.stubGlobal("AudioContext", FakeContext);
    vi.stubGlobal("window", globalThis);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("plays chunks back to back even when little audio is queued", () => {
    const player = new PcmOutputPlayer({ onPosition: () => {} });
    player.enqueue(0, chunk);
    ctx.currentTime = 0.2; // 40 ms of the first chunk left, less than the start buffer
    player.enqueue(0, chunk);
    expect(starts[0]).toBeCloseTo(0.14);
    expect(starts[1]).toBeCloseTo(0.24);
    ctx.currentTime = 1; // ran dry: buffer again
    player.enqueue(0, chunk);
    expect(starts[2]).toBeCloseTo(1.14);
    clearInterval((player as unknown as { timer: number }).timer);
  });
});

describe("startMicStreamer", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(["AudioContext", "addModule", "AudioWorkletNode"])(
    "turns the microphone off when %s fails",
    async (failing) => {
      const failWhen = (name: string) => {
        if (name === failing) throw new Error(`${name} failed`);
      };
      const stop = vi.fn();
      const stream = { getTracks: () => [{ stop }] };
      vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => stream } });
      vi.stubGlobal(
        "AudioContext",
        class {
          state = "running";
          audioWorklet = { addModule: async () => failWhen("addModule") };
          constructor() {
            failWhen("AudioContext");
          }
          createMediaStreamSource() {}
          async close() {}
        },
      );
      vi.stubGlobal(
        "AudioWorkletNode",
        class {
          constructor() {
            failWhen("AudioWorkletNode");
          }
        },
      );
      await expect(startMicStreamer({ onChunk: () => {} })).rejects.toThrow(`${failing} failed`);
      expect(stop).toHaveBeenCalledOnce();
    },
  );
});
