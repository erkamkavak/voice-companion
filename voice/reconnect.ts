/**
 * When a dropped call may come back by itself. Reconnecting turns the microphone on again without
 * a click, so it is only for short drops while the user is still there.
 */
export const RECONNECT_WINDOW_MS = 60_000;
/** A call that ran this long was healthy, so its next drop gets a fresh set of tries. */
const HEALTHY_CALL_MS = 30_000;
const RETRY_DELAYS_MS = [500, 1_500, 3_000, 5_000, 8_000];

export interface ReconnectState {
  readonly droppedAt: number;
  readonly attempt: number;
}

/** State after a drop or a failed try. Keeps counting when the call never got healthy again. */
export function noteDrop(
  previous: ReconnectState | null,
  readyAt: number | null,
  now: number,
): ReconnectState {
  const wasHealthy = readyAt !== null && now - readyAt >= HEALTHY_CALL_MS;
  if (previous === null || wasHealthy) return { droppedAt: now, attempt: 0 };
  return { droppedAt: previous.droppedAt, attempt: previous.attempt + 1 };
}

/** Milliseconds until the next try, or null to give up and wait for the user. */
export function nextReconnectDelay(state: ReconnectState, now: number): number | null {
  const delay = RETRY_DELAYS_MS[Math.min(state.attempt, RETRY_DELAYS_MS.length - 1)]!;
  return isReconnectExpired(state, now + delay) ? null : delay;
}

/** Also true when the computer slept, which makes a timer or a connection come late. */
export function isReconnectExpired(
  { droppedAt }: Pick<ReconnectState, "droppedAt">,
  now: number,
): boolean {
  return now - droppedAt > RECONNECT_WINDOW_MS;
}

/** The microphone delivers audio about ten times a second, even muted, unless the computer sleeps. */
const SLEEP_GAP_MS = 15_000;
/** A drop this soon after waking counts as caused by the sleep. */
const AFTER_SLEEP_MS = 120_000;

/**
 * Notices that the computer slept, from gaps in the microphone audio. A connection lost to sleep
 * must not come back by itself: that would turn the microphone on with nobody there.
 */
export class SleepWatch {
  private lastAudioAt: number | null = null;
  private wokeAt: number | null = null;

  noteAudio(): void {
    const now = Date.now();
    if (this.lastAudioAt !== null && now - this.lastAudioAt > SLEEP_GAP_MS) this.wokeAt = now;
    this.lastAudioAt = now;
  }

  sleptRecently(): boolean {
    const now = Date.now();
    return (
      (this.lastAudioAt !== null && now - this.lastAudioAt > SLEEP_GAP_MS) ||
      (this.wokeAt !== null && now - this.wokeAt < AFTER_SLEEP_MS)
    );
  }
}
