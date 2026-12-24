import type { ModelSelection, ScopedThreadRef } from "@t3tools/contracts";
import { useEffect } from "react";
import { create } from "zustand";

import { randomUUID } from "../lib/utils";
import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import type { OmnioConnectionStatus } from "./omnioClient";
import type { VoiceController } from "./voiceController";

// ── State ────────────────────────────────────────────────────────────────────────────────────────

/** The chat open in the main view, as its ChatView reports it. */
export interface ActiveChat {
  readonly threadRef: ScopedThreadRef | null;
  readonly threadId: string | null;
  readonly threadTitle: string | null;
  readonly isDraft: boolean;
  readonly projectTitle: string | null;
  readonly projectCwd: string | null;
  readonly branch: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly phase: string;
  readonly recentMessages: ReadonlyArray<{
    readonly role: "user" | "assistant";
    readonly text: string;
  }>;
}

/** What voice needs from the composer of the active chat. */
export interface ActiveChatActions {
  /** Sends through the composer. Only for a chat that is not on the server yet. */
  readonly sendDraft: (prompt: string) => Promise<void>;
  /** The model picked in the composer, which the user may have changed since the last message. */
  readonly getModelSelection: () => ModelSelection | null;
}

/** The chat voice works in, which may not be the one on screen. */
export interface BoundChat {
  readonly threadRef: ScopedThreadRef | null;
  readonly threadId: string;
  readonly title: string;
  readonly projectTitle: string | null;
  readonly isDraft: boolean;
  /** Set when it is a side chat: it shows as a tab in this parent's right panel. */
  readonly parentThreadId?: string | null;
}

export type VoiceMessage =
  | { readonly id: string; readonly kind: "user"; readonly text: string }
  | {
      readonly id: string;
      readonly kind: "voice";
      readonly outputIndex: number;
      readonly text: string;
      readonly spokenChars: number | null;
      readonly final: boolean;
    }
  | {
      readonly id: string;
      readonly kind: "chat_response";
      readonly title: string;
      readonly text: string;
    }
  | { readonly id: string; readonly kind: "action"; readonly text: string };

/** "reconnecting": the call dropped and is coming back by itself. */
export type VoiceStatus = OmnioConnectionStatus | "reconnecting";

interface VoiceState {
  readonly status: VoiceStatus;
  readonly error: string | null;
  readonly muted: boolean;
  readonly speaking: boolean;
  /** What the user is saying right now. */
  readonly hearing: string;
  readonly lastUserTranscript: string | null;
  readonly messages: ReadonlyArray<VoiceMessage>;

  readonly startedAt: number | null;
  readonly endedAt: number | null;
  readonly durationSec: number | null;
  /** Soniox's id of the last call, for Continue. */
  readonly lastInteractionId: string | null;
  /** Where the call that just ended was (null = All chats), so Continue returns there. */
  readonly lastCall: { readonly boundChat: BoundChat | null } | null;

  /** null: All chats. */
  readonly boundChat: BoundChat | null;
  readonly activeChat: ActiveChat | null;
  readonly activeChatActions: ActiveChatActions | null;

  readonly settingsOpen: boolean;
  readonly cardMinimized: boolean;
}

const NO_CALL = {
  error: null,
  hearing: "",
  messages: [],
  startedAt: null,
  endedAt: null,
  durationSec: null,
  lastCall: null,
} satisfies Partial<VoiceState>;

export const useVoiceStore = create<VoiceState>(() => ({
  ...NO_CALL,
  status: "idle",
  muted: false,
  speaking: false,
  lastUserTranscript: null,
  lastInteractionId: null,
  boundChat: null,
  activeChat: null,
  activeChatActions: null,
  settingsOpen: false,
  cardMinimized: false,
}));

export function isLive({ status }: VoiceState): boolean {
  return status === "connecting" || status === "ready" || status === "reconnecting";
}

export function activeThreadId({ activeChat }: VoiceState): string | null {
  return activeChat?.threadId ?? null;
}

// ── The call ─────────────────────────────────────────────────────────────────────────────────────

export function markCallStarted(): void {
  useVoiceStore.setState({ startedAt: Date.now(), endedAt: null, durationSec: null });
}

export function markCallEnded(): void {
  useVoiceStore.setState((state) => {
    // Never got connected: keep the numbers of the call it was meant to continue.
    if (state.startedAt === null || state.endedAt !== null) return state;
    const endedAt = Date.now();
    const durationSec = Math.max(1, Math.round((endedAt - state.startedAt) / 1000));
    return { endedAt, durationSec, lastCall: { boundChat: state.boundChat } };
  });
}

/** Forgets the last call and its transcript. */
export function clearCall(): void {
  useVoiceStore.setState(NO_CALL);
}

/** The last call as the user sees it, to put back when a new one never gets through. */
export function readLastCall() {
  const { messages, startedAt, endedAt, durationSec, lastCall, lastInteractionId } =
    useVoiceStore.getState();
  return { messages, startedAt, endedAt, durationSec, lastCall, lastInteractionId };
}

// ── Transcript ───────────────────────────────────────────────────────────────────────────────────

const MAX_MESSAGES = 100;

function append(messages: ReadonlyArray<VoiceMessage>, message: VoiceMessage) {
  return { messages: [...messages.slice(-(MAX_MESSAGES - 1)), message] };
}

export function addUserMessage(text: string): void {
  useVoiceStore.setState(({ messages }) =>
    append(messages, { id: randomUUID(), kind: "user", text }),
  );
}

/** One line about something voice did, like "Showing src/auth.ts". */
export function addAction(text: string): void {
  useVoiceStore.setState(({ messages }) =>
    append(messages, { id: randomUUID(), kind: "action", text }),
  );
}

export function addChatResponse(title: string, text: string): void {
  useVoiceStore.setState(({ messages }) =>
    append(messages, { id: randomUUID(), kind: "chat_response", title, text }),
  );
}

/** Adds what voice says, or updates it as more text arrives and more of it has been heard. */
export function updateSpokenText(
  outputIndex: number,
  text: string,
  spokenChars: number | null,
  final: boolean,
): void {
  useVoiceStore.setState(({ messages }) => {
    const existing = messages.find((m) => m.kind === "voice" && m.outputIndex === outputIndex);
    if (existing?.kind !== "voice") {
      return append(messages, {
        id: randomUUID(),
        kind: "voice",
        outputIndex,
        text,
        spokenChars: spokenChars ?? 0,
        final,
      });
    }
    const heard =
      spokenChars === null
        ? existing.spokenChars
        : Math.max(existing.spokenChars ?? 0, spokenChars);
    const updated = {
      ...existing,
      text,
      spokenChars: final ? text.length : heard,
      final: final || existing.final,
    };
    return { messages: messages.map((m) => (m === existing ? updated : m)) };
  });
}

export function removeSpokenText(outputIndex: number): void {
  useVoiceStore.setState(({ messages }) => ({
    messages: messages.filter((m) => m.kind !== "voice" || m.outputIndex !== outputIndex),
  }));
}

/** Output numbers restart in a resumed call; keeps the old lines from being overwritten. */
export function sealSpokenText(): void {
  useVoiceStore.setState(({ messages }) => ({
    messages: messages.map((m) =>
      m.kind === "voice" ? { ...m, outputIndex: -1, final: true } : m,
    ),
  }));
}

// ── Which chat ───────────────────────────────────────────────────────────────────────────────────

/** The only way voice moves during a call: to another chat, or to All chats (null). */
export function bindVoiceTo(
  boundChat: BoundChat | null,
  label = boundChat ? `Voice is now in ${boundChat.title}` : "Voice is now on all chats",
): void {
  useVoiceStore.setState({ boundChat });
  addAction(label);
}

function setActiveChat(activeChat: ActiveChat, activeChatActions: ActiveChatActions): void {
  useVoiceStore.setState(({ boundChat }) => {
    if (boundChat === null || boundChat.threadId !== activeChat.threadId) {
      return { activeChat, activeChatActions };
    }
    // Voice is on this chat, which may just have got a title or been saved to the server.
    const fresh: BoundChat = {
      ...boundChat,
      threadRef: activeChat.threadRef ?? boundChat.threadRef,
      title: activeChat.threadTitle ?? boundChat.title,
      projectTitle: activeChat.projectTitle ?? boundChat.projectTitle,
      isDraft: activeChat.isDraft,
    };
    const changed =
      fresh.title !== boundChat.title ||
      fresh.isDraft !== boundChat.isDraft ||
      (fresh.threadRef !== null && boundChat.threadRef === null);
    return { activeChat, activeChatActions, boundChat: changed ? fresh : boundChat };
  });
}

/** The end of a chat, cut short: enough to know what it is about. */
export function lastMessagesForVoice(
  messages: ReadonlyArray<{ readonly role: string; readonly text: string }>,
): ActiveChat["recentMessages"] {
  return messages
    .flatMap(({ role, text }) => {
      if ((role !== "user" && role !== "assistant") || !text.trim()) return [];
      return [{ role, text: text.trim().slice(0, 400) } as const];
    })
    .slice(-4);
}

/**
 * Called by every ChatView. Pass null unless it is the main view's chat: voice is one app-wide call,
 * and side chats, workflow panes, pop-outs and threads kept alive under Settings would steal it.
 */
export function useReportActiveChat(chat: ActiveChat | null, actions: ActiveChatActions): void {
  const contentKey = chat === null ? null : JSON.stringify(chat);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the chat on screen to voice
  useEffect(() => {
    if (chat !== null) setActiveChat(chat, actions);
  }, [contentKey]);

  // Only when the chat leaves the screen, not on every update, so voice never sees a flicker to
  // "no chat open".
  const isMainView = chat !== null;
  const threadId = chat?.threadId ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- paired cleanup for the effect above
  useEffect(() => {
    if (!isMainView) return;
    return () => {
      if (activeThreadId(useVoiceStore.getState()) !== threadId) return;
      useVoiceStore.setState({ activeChat: null, activeChatActions: null });
    };
  }, [isMainView, threadId]);
}

// ── Where the call shows ─────────────────────────────────────────────────────────────────────────

/**
 * One rule for every surface, so exactly one of them shows the call:
 *
 * - "chat":         voice is on the active chat. The card sits above its composer.
 * - "behind-panel": the same, but the maximized right panel covers the chat. The sidebar shows the
 *                   call.
 * - "side-chat":    voice is on a side chat that is open beside the active chat. The card sits above
 *                   the side chat's composer.
 * - "elsewhere":    voice is on a chat that is not on screen. The sidebar shows the call.
 * - "all-chats":    voice is on no single chat. The sidebar shows the call.
 */
export type VoicePlacement = "chat" | "behind-panel" | "side-chat" | "elsewhere" | "all-chats";

type PanelsByThread = ReturnType<typeof useRightPanelStore.getState>["byThreadKey"];

function placementOf(
  boundChat: BoundChat | null,
  activeId: string | null,
  activeRef: ScopedThreadRef | null,
  panels: PanelsByThread,
): VoicePlacement {
  if (boundChat === null) return "all-chats";
  const panel = selectThreadRightPanelState(panels, activeRef);
  if (boundChat.threadId === activeId) {
    return panel.isOpen && panel.maximized ? "behind-panel" : "chat";
  }
  const isSideChatOfActive = activeId !== null && boundChat.parentThreadId === activeId;
  const isTabOpen = panel.isOpen && panel.activeSurfaceId === `thread:${boundChat.threadId}`;
  return isSideChatOfActive && isTabOpen ? "side-chat" : "elsewhere";
}

function activeThreadRef({ activeChat }: VoiceState): ScopedThreadRef | null {
  return activeChat?.threadRef ?? null;
}

export function getVoicePlacement(): VoicePlacement {
  const state = useVoiceStore.getState();
  return placementOf(
    state.boundChat,
    activeThreadId(state),
    activeThreadRef(state),
    useRightPanelStore.getState().byThreadKey,
  );
}

export function useVoicePlacement(): VoicePlacement {
  const boundChat = useVoiceStore((s) => s.boundChat);
  const activeId = useVoiceStore(activeThreadId);
  const activeRef = useVoiceStore(activeThreadRef);
  return useRightPanelStore((s) => placementOf(boundChat, activeId, activeRef, s.byThreadKey));
}

// ── Controller ───────────────────────────────────────────────────────────────────────────────────

// Kept here, so the components do not have to import the controller and everything behind it.
let controller: VoiceController | null = null;

export function getVoiceController(): VoiceController | null {
  return controller;
}

export function setVoiceController(next: VoiceController | null): void {
  controller = next;
}
