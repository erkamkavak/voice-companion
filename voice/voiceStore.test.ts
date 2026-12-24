import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useRightPanelStore } from "../rightPanelStore";
import {
  bindVoiceTo,
  clearCall,
  getVoicePlacement,
  lastMessagesForVoice,
  markCallEnded,
  markCallStarted,
  sealSpokenText,
  updateSpokenText,
  useVoiceStore,
  type ActiveChat,
} from "./voiceStore";

const store = () => useVoiceStore.getState();
const env = EnvironmentId.make("env");
const ref = (id: string) => scopeThreadRef(env, ThreadId.make(id));
const chat = (id: string, parentThreadId: string | null = null) => ({
  threadRef: ref(id),
  threadId: id,
  title: id,
  projectTitle: null,
  isDraft: false,
  parentThreadId,
});
const view = (threadId: string) =>
  useVoiceStore.setState({ activeChat: { threadId, threadRef: ref(threadId) } as ActiveChat });

describe("voice call", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearCall();
    useVoiceStore.setState({ boundChat: null });
  });
  afterEach(() => vi.useRealTimers());

  it("keeps the real call length when a later try to continue it fails", () => {
    markCallStarted();
    vi.advanceTimersByTime(120_000);
    markCallEnded();
    vi.advanceTimersByTime(3_600_000);
    markCallEnded();
    expect(store().durationSec).toBe(120);
  });

  it("remembers that the ended call was in All chats mode", () => {
    markCallStarted();
    markCallEnded();
    bindVoiceTo(chat("other"));
    expect(store().lastCall).toEqual({ boundChat: null });
  });

  it("does not overwrite earlier lines when a resumed call restarts its numbering", () => {
    updateSpokenText(0, "Before", null, true);
    sealSpokenText();
    updateSpokenText(0, "After", null, false);
    updateSpokenText(0, "After that", 3, false);
    expect(store().messages.map((m) => m.text)).toEqual(["Before", "After that"]);
  });
});

describe("where the call shows", () => {
  it("is where the bound chat is", () => {
    view("main");
    bindVoiceTo(null);
    expect(getVoicePlacement()).toBe("all-chats");
    bindVoiceTo(chat("main"));
    expect(getVoicePlacement()).toBe("chat");
    bindVoiceTo(chat("other"));
    expect(getVoicePlacement()).toBe("elsewhere");
  });

  it("is on a side chat only while its tab is open beside the parent", () => {
    view("main");
    bindVoiceTo(chat("side", "main"));
    expect(getVoicePlacement()).toBe("elsewhere");
    useRightPanelStore.getState().openThread(ref("main"), ThreadId.make("side"));
    expect(getVoicePlacement()).toBe("side-chat");
    useRightPanelStore.getState().close(ref("main"));
    expect(getVoicePlacement()).toBe("elsewhere");
  });
});

it("shows the call in the sidebar while the maximized right panel covers the chat", () => {
  const panel = useRightPanelStore.getState();
  view("covered");
  bindVoiceTo(chat("covered"));
  panel.open(ref("covered"), "diff");
  expect(getVoicePlacement()).toBe("chat");
  panel.setMaximized(ref("covered"), true);
  expect(getVoicePlacement()).toBe("behind-panel");
  panel.close(ref("covered"));
  expect(getVoicePlacement()).toBe("chat");
});

it("reports only the last few messages of a chat, cut short", () => {
  const messages = [
    { role: "user", text: "first" },
    { role: "system", text: "hidden" },
    ...["a", "b", "c"].map((text) => ({ role: "assistant", text })),
    { role: "user", text: ` ${"x".repeat(500)} ` },
    { role: "assistant", text: "  " },
  ];
  expect(lastMessagesForVoice(messages).map((m) => m.text)).toEqual([
    "a",
    "b",
    "c",
    "x".repeat(400),
  ]);
});
