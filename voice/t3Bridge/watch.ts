import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";

import {
  resolveBackgroundThreadRequest,
  resolveBackgroundThreadRunStatus,
} from "../../components/backgroundThreadAnnouncement";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useRightPanelStore } from "../../rightPanelStore";
import type { AppRouter } from "../../router";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { liveShellEnvironmentIdsAtom } from "../../state/shell";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import { addAction, addChatResponse, useVoiceStore } from "../voiceStore";
import {
  findThreadById,
  getLastAnswer,
  getViewedThreadRef,
  listVisibleThreads,
  MAX_ANSWER_CHARS,
  refOf,
  truncate,
  type VisibleThread,
} from "./chats";
import { buildState, fitEventJson, type StateName } from "./state";

/** Enough to announce another chat's result; read_thread has the rest. */
const MAX_OTHER_CHAT_ANSWER_CHARS = 700;
const STATE_PUSH_DELAY_MS = 200;
/** The end of a run can arrive before its answer. */
const ANSWER_GRACE_MS = 4_000;

export interface T3Watcher {
  /** Reports the answer of a side chat that voice started for a quick lookup. */
  readonly watchSideChat: (ref: ScopedThreadRef, title: string) => void;
  /** Sends all state again, changed or not. */
  readonly resendState: () => void;
  readonly stop: () => void;
}

/**
 * Keeps Omnio up to date during a call: state when something changes on screen or in a chat, and an
 * event when a chat finishes or needs the user.
 *
 * What is on screen goes in state, not in an event per navigation: events can make Omnio speak, and
 * only 20 a minute are accepted.
 */
export function watchT3(input: {
  readonly router: AppRouter;
  readonly onStateChange: (name: StateName, content: string | null) => void;
  readonly onEvent: (content: string) => void;
}): T3Watcher {
  // ── State ──
  let sentState: Partial<Record<StateName, string | null>> = {};
  const pushState = () => {
    const state = buildState(input.router);
    for (const name of ["available_chats", "bound_chat", "viewed_page"] as const) {
      if (state[name] !== sentState[name]) input.onStateChange(name, state[name]);
    }
    sentState = state;
  };

  // Typing and streaming change the sources many times a second; building the state walks every
  // chat, so do it once things pause.
  let pushTimer: number | null = null;
  const schedulePush = () => {
    if (pushTimer !== null) return;
    pushTimer = window.setTimeout(() => {
      pushTimer = null;
      pushState();
    }, STATE_PUSH_DELAY_MS);
  };

  // ── Events ──
  /** State first, so Omnio has the current picture when it reacts to the event. */
  const sendEvent = (event: Record<string, unknown>) => {
    pushState();
    input.onEvent(fitEventJson(event));
  };

  const reportedAnswerByKey = new Map<string, string>();
  const reportAnswer = (
    ref: ScopedThreadRef,
    title: string,
    provider: string | null,
    event: "thread_response" | "side_thread_response" = "thread_response",
  ): boolean => {
    const key = scopedThreadKey(ref);
    const answer = getLastAnswer(ref);
    // Never a part of an answer: it is reported once, so the rest would be lost.
    if (!answer?.final || reportedAnswerByKey.get(key) === answer.id) return false;
    reportedAnswerByKey.set(key, answer.id);
    const isBound = isBoundChat(ref.threadId);
    const inFull = isBound || event === "side_thread_response";
    const response = truncate(answer.text, inFull ? MAX_ANSWER_CHARS : MAX_OTHER_CHAT_ANSWER_CHARS);
    addChatResponse(title, response);
    sendEvent({
      event,
      thread_id: ref.threadId,
      title,
      provider,
      is_bound_chat: isBound,
      response,
    });
    return true;
  };

  const graceTimers = new Set<number>();
  const afterGrace = (run: () => void) => {
    const timer = window.setTimeout(() => {
      graceTimers.delete(timer);
      run();
    }, ANSWER_GRACE_MS);
    graceTimers.add(timer);
  };

  // ── Side lookups ──
  const sideChats = new Map<string, () => void>();
  const stopWatchingSideChat = (key: string) => {
    sideChats.get(key)?.();
    sideChats.delete(key);
  };

  const watchSideChat = (ref: ScopedThreadRef, title: string) => {
    const key = scopedThreadKey(ref);
    if (sideChats.has(key)) return;
    const detailAtom = environmentThreadDetails.stateAtom(ref);
    const unsubscribe = appAtomRegistry.subscribe(detailAtom, () => {
      const detail = appAtomRegistry.get(detailAtom);
      if (Option.isNone(detail.data)) return;
      const latestRun = detail.data.value.runs.at(-1);
      if (!latestRun || latestRun.completedAt === null) return;
      // Only the side chat's own answer, never one it carries over from its parent.
      if (latestRun.threadId !== ref.threadId) return;
      if (getLastAnswer(ref)?.runId !== latestRun.id) return;
      if (reportAnswer(ref, title, null, "side_thread_response")) stopWatchingSideChat(key);
    });
    sideChats.set(key, unsubscribe);
  };

  /** If no answer arrives, the lookup failed or was stopped: say so, or Omnio waits forever. */
  const reportMissingSideAnswer = (thread: VisibleThread, key: string, status: string | null) => {
    afterGrace(() => {
      if (!sideChats.has(key)) return;
      stopWatchingSideChat(key);
      sendEvent({
        event: "side_thread_response",
        thread_id: thread.id,
        title: thread.title,
        status,
        response: null,
        message: "The side lookup ended without an answer.",
      });
    });
  };

  // ── The bound chat ──
  // Its messages stay loaded, also when the user looks at another chat.
  let boundKey: string | null = null;
  let stopWatchingBoundChat = () => {};

  const watchBoundChat = () => {
    const { boundChat } = useVoiceStore.getState();
    const thread = boundChat ? findThreadById(boundChat.threadId) : null;
    const ref = thread ? refOf(thread) : (boundChat?.threadRef ?? getViewedThreadRef(input.router));
    const key = ref ? scopedThreadKey(ref) : null;
    if (key === boundKey) return;
    stopWatchingBoundChat();
    stopWatchingBoundChat = () => {};
    boundKey = key;
    if (!ref || !key) return;

    const detailAtom = environmentThreadDetails.stateAtom(ref);
    const isLoaded = () => Option.isSome(appAtomRegistry.get(detailAtom).data);
    /** An answer from before voice came here is old news. */
    const skipCurrentAnswer = () => {
      const answer = getLastAnswer(ref);
      if (answer?.final) reportedAnswerByKey.set(key, answer.id);
    };
    skipCurrentAnswer();
    let waitingForOldMessages =
      thread !== null && resolveBackgroundThreadRunStatus(thread) !== "running" && !isLoaded();

    stopWatchingBoundChat = appAtomRegistry.subscribe(detailAtom, () => {
      if (waitingForOldMessages) {
        if (!isLoaded()) return;
        waitingForOldMessages = false;
        skipCurrentAnswer();
        pushState();
        return;
      }
      const current = findThreadById(String(ref.threadId));
      if (!current || resolveBackgroundThreadRunStatus(current) === "running") return;
      reportAnswer(ref, current.title, providerOf(current));
      schedulePush();
    });
  };

  // ── All chats ──
  const statusByKey = new Map<string, string | null>();
  const requestByKey = new Map<string, string | null>();
  /** Notes where a chat is now, and returns what changed since the last look. */
  const noteProgress = (thread: VisibleThread) => {
    const key = scopedThreadKey(refOf(thread));
    const status = resolveBackgroundThreadRunStatus(thread);
    const { request, requestId } = resolveBackgroundThreadRequest(thread);
    const openRequest = requestId ? String(requestId) : null;
    const finished = statusByKey.get(key) === "running" && status !== "running";
    const isNewRequest = openRequest !== null && openRequest !== requestByKey.get(key);
    statusByKey.set(key, status);
    requestByKey.set(key, openRequest);
    return { key, status, finished, newRequest: isNewRequest ? request : null };
  };

  const reportFinished = (thread: VisibleThread, status: string | null) =>
    sendEvent({
      event: "thread_finished",
      thread_id: thread.id,
      title: thread.title,
      provider: providerOf(thread),
      is_bound_chat: isBoundChat(thread.id),
      status,
    });

  /** watchBoundChat reports the answer when it arrives; a run without one still has to be told. */
  const reportFinishedWithoutAnswer = (
    thread: VisibleThread,
    key: string,
    status: string | null,
  ) => {
    const reportedBefore = reportedAnswerByKey.get(key);
    afterGrace(() => {
      const isReported =
        reportedAnswerByKey.get(key) !== reportedBefore || hasFinalAnswerOfLatestRun(thread);
      if (!isReported && statusByKey.get(key) !== "running") reportFinished(thread, status);
    });
  };

  const checkThreads = () => {
    watchBoundChat();
    for (const thread of listVisibleThreads()) {
      const { key, status, finished, newRequest } = noteProgress(thread);
      if (newRequest !== null) {
        // Never move the screen here: the user may be typing in another chat.
        addAction(`Approval needed in ${thread.title}`);
        sendEvent({
          event: "needs_user_approval",
          thread_id: thread.id,
          title: thread.title,
          is_bound_chat: isBoundChat(thread.id),
          request_kind: newRequest,
          message:
            "Thread is waiting for user approval or input on screen. Do not approve by voice; tell the user, and offer to open the chat if it is not on screen.",
        });
      }
      if (!finished) continue;
      if (sideChats.has(key)) {
        reportMissingSideAnswer(thread, key, status);
        continue;
      }
      if (hasFinalAnswerOfLatestRun(thread)) {
        reportAnswer(refOf(thread), thread.title, providerOf(thread));
      } else if (isBoundChat(thread.id)) {
        if (reportAnswer(refOf(thread), thread.title, providerOf(thread))) continue;
        reportFinishedWithoutAnswer(thread, key, status);
      } else {
        reportFinished(thread, status);
      }
    }
    schedulePush();
  };

  // What is already so when the call starts is not news.
  for (const thread of listVisibleThreads()) noteProgress(thread);
  watchBoundChat();
  pushState();

  const unsubscribes = [
    appAtomRegistry.subscribe(environmentThreadShells.quietThreadShellsAtom, checkThreads),
    appAtomRegistry.subscribe(liveShellEnvironmentIdsAtom, checkThreads),
    input.router.subscribe("onResolved", checkThreads),
    useRightPanelStore.subscribe(schedulePush),
    useComposerDraftStore.subscribe(schedulePush),
    useVoiceStore.subscribe((state, previous) => {
      const moved = state.boundChat !== previous.boundChat;
      if (!moved && state.activeChat === previous.activeChat) return;
      watchBoundChat();
      if (moved) pushState();
      else schedulePush();
    }),
  ];

  return {
    watchSideChat,
    resendState: () => {
      sentState = {};
      pushState();
    },
    stop: () => {
      if (pushTimer !== null) window.clearTimeout(pushTimer);
      for (const timer of graceTimers) window.clearTimeout(timer);
      for (const key of [...sideChats.keys()]) stopWatchingSideChat(key);
      stopWatchingBoundChat();
      for (const unsubscribe of unsubscribes) unsubscribe();
    },
  };
}

function isBoundChat(threadId: string): boolean {
  return useVoiceStore.getState().boundChat?.threadId === String(threadId);
}

/** Messages kept from an earlier visit may not have the new answer yet. */
function hasFinalAnswerOfLatestRun(thread: VisibleThread): boolean {
  const answer = getLastAnswer(refOf(thread));
  return answer !== null && answer.final && answer.runId === (thread.latestRun?.runId ?? null);
}

function providerOf(thread: VisibleThread): string | null {
  return thread.modelSelection?.instanceId ?? null;
}
