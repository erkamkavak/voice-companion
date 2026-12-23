import type { VoiceMessage } from "./voiceStore";

const SETTINGS_KEY = "t3code.omnioVoice.settings.v1";
const INTERACTION_BY_THREAD_KEY = "t3code.omnioVoice.lastInteractionByThread.v1";
const CALL_BY_THREAD_KEY = "t3code.omnioVoice.lastSessionByThread.v1";
const MAX_SAVED_INTERACTIONS = 50;
const MAX_SAVED_CALLS = 20;
const MAX_SAVED_MESSAGES = 60;

/** Storage can be full, blocked, or hold something unreadable; voice works without it. */
function read<T>(key: string): Partial<T> {
  try {
    return (JSON.parse(window.localStorage.getItem(key) ?? "{}") as Partial<T> | null) ?? {};
  } catch {
    return {};
  }
}

function write(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // See read().
  }
}

/** Calls are saved under their chat. An All chats call (null) has its own place. */
function placeOf(threadId: string | null): string {
  return threadId ?? "__default__";
}

function writeForThread<T>(key: string, threadId: string | null, value: T, limit: number): void {
  const entries = Object.entries({ ...read<Record<string, T>>(key), [placeOf(threadId)]: value });
  write(key, Object.fromEntries(entries.slice(-limit)));
}

// ── Settings ─────────────────────────────────────────────────────────────────────────────────────

export interface VoiceSettings {
  readonly apiKey: string;
  readonly voice: string;
}

const DEFAULT_VOICE = "Emma";

export function loadSettings(): VoiceSettings {
  const { apiKey, voice } = read<VoiceSettings>(SETTINGS_KEY);
  return { apiKey: apiKey?.trim() ?? "", voice: voice?.trim() || DEFAULT_VOICE };
}

export function saveSettings(settings: VoiceSettings): void {
  write(SETTINGS_KEY, settings);
}

// ── Last call of each chat ───────────────────────────────────────────────────────────────────────

export interface SavedCall {
  readonly interactionId: string;
  readonly endedAt: number | null;
  readonly durationSec: number | null;
  readonly messages: ReadonlyArray<VoiceMessage>;
}

export function loadCall(threadId: string | null): SavedCall | null {
  const call = read<Record<string, SavedCall>>(CALL_BY_THREAD_KEY)[placeOf(threadId)];
  if (!call?.interactionId) return null;
  return {
    ...call,
    messages: call.messages.map((m) =>
      m.kind === "voice" ? { ...m, spokenChars: m.text.length, final: true } : m,
    ),
  };
}

export function saveCall(threadId: string | null, call: SavedCall): void {
  const messages = call.messages.slice(-MAX_SAVED_MESSAGES);
  writeForThread(CALL_BY_THREAD_KEY, threadId, { ...call, messages }, MAX_SAVED_CALLS);
}

export function deleteCall(threadId: string | null): void {
  const { [placeOf(threadId)]: _deleted, ...rest } =
    read<Record<string, SavedCall>>(CALL_BY_THREAD_KEY);
  write(CALL_BY_THREAD_KEY, rest);
}

/** Outlives the saved call: a dismissed transcript can still be continued from the settings. */
export function loadLastInteractionId(threadId: string | null): string | null {
  return read<Record<string, string>>(INTERACTION_BY_THREAD_KEY)[placeOf(threadId)] || null;
}

export function saveLastInteractionId(threadId: string | null, interactionId: string): void {
  writeForThread(INTERACTION_BY_THREAD_KEY, threadId, interactionId, MAX_SAVED_INTERACTIONS);
}
