import { describe, expect, it } from "vite-plus/test";

import { isReconnectExpired, nextReconnectDelay, noteDrop, type ReconnectState } from "./reconnect";

describe("reconnect", () => {
  it("tries quickly, then slower, and stops within a minute", () => {
    let now = 1_000_000;
    let state: ReconnectState | null = null;
    const delays: number[] = [];
    for (let i = 0; i < 50; i += 1) {
      state = noteDrop(state, null, now);
      const delay = nextReconnectDelay(state, now);
      if (delay === null) break;
      delays.push(delay);
      now += delay;
    }
    expect(delays.slice(0, 3)).toEqual([500, 1_500, 3_000]);
    expect(delays.length).toBeLessThan(15);
    expect(now - 1_000_000).toBeLessThanOrEqual(60_000);
  });

  it("starts over after a healthy call but not when the call keeps dropping", () => {
    const first = noteDrop(null, 0, 100_000);
    expect(noteDrop(first, 101_000, 105_000)).toEqual({ droppedAt: 100_000, attempt: 1 });
    expect(noteDrop(first, 101_000, 200_000)).toEqual({ droppedAt: 200_000, attempt: 0 });
  });

  it("is expired when the retry fires after a sleep", () => {
    const state = noteDrop(null, 0, 100_000);
    expect(isReconnectExpired(state, 101_000)).toBe(false);
    expect(isReconnectExpired(state, 700_000)).toBe(true);
  });
});
