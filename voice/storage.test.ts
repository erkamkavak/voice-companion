import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  deleteCall,
  loadCall,
  loadLastInteractionId,
  loadSettings,
  saveCall,
  saveLastInteractionId,
  saveSettings,
} from "./storage";

const saved = new Map<string, string>();
const call = (interactionId: string) => ({
  interactionId,
  endedAt: 1,
  durationSec: 2,
  messages: [{ id: "a", kind: "action", text: "Done" } as const],
});

describe("voice storage", () => {
  beforeEach(() => {
    saved.clear();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => saved.get(key) ?? null,
        setItem: (key: string, value: string) => saved.set(key, value),
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps an All chats call apart from the calls of chats", () => {
    saveCall(null, call("all"));
    saveCall("t1", call("one"));
    expect(loadCall(null)?.interactionId).toBe("all");
    deleteCall("t1");
    expect(loadCall("t1")).toBeNull();
    expect(loadCall(null)).toEqual(call("all"));
  });

  it("reads transcripts saved by earlier versions as fully spoken", () => {
    const old = { id: "v", kind: "voice", text: "Hello", outputIndex: 0 };
    saved.set(
      "t3code.omnioVoice.lastSessionByThread.v1",
      JSON.stringify({ t1: { ...call("one"), messages: [old] } }),
    );
    expect(loadCall("t1")?.messages).toEqual([{ ...old, spokenChars: 5, final: true }]);
  });

  it("forgets the oldest calls first", () => {
    for (let i = 0; i < 60; i += 1) {
      saveLastInteractionId(`t${i}`, `i${i}`);
      saveCall(`t${i}`, call(`i${i}`));
    }
    expect(loadLastInteractionId("t9")).toBeNull();
    expect(loadLastInteractionId("t10")).toBe("i10");
    expect(loadCall("t39")).toBeNull();
    expect(loadCall("t40")).not.toBeNull();
  });

  it("falls back to defaults when nothing usable is saved", () => {
    saved.set("t3code.omnioVoice.settings.v1", "not json");
    expect(loadSettings()).toEqual({ apiKey: "", voice: "Emma" });
    saveSettings({ apiKey: " key ", voice: " " });
    expect(loadSettings()).toEqual({ apiKey: "key", voice: "Emma" });
  });
});
