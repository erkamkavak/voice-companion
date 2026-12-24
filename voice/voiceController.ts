import { useRightPanelStore } from "../rightPanelStore";
import type { AppRouter } from "../router";
import { OmnioVoiceClient, type OmnioConnectionStatus } from "./omnioClient";
import { isReconnectExpired, nextReconnectDelay, noteDrop, type ReconnectState } from "./reconnect";
import {
  loadCall,
  loadLastInteractionId,
  loadSettings,
  saveCall,
  saveLastInteractionId,
  type VoiceSettings,
} from "./storage";
import { findBoundChat, getActiveBoundChat, openChat } from "./t3Bridge/chats";
import { OMNIO_INSTRUCTIONS } from "./t3Bridge/prompt";
import { buildRecognitionTerms, buildState, fitEventJson } from "./t3Bridge/state";
import { OMNIO_TOOLS, runTool } from "./t3Bridge/tools";
import type { ToolHost } from "./t3Bridge/tools/tool";
import { watchT3, type T3Watcher } from "./t3Bridge/watch";
import {
  activeThreadId,
  addAction,
  addUserMessage,
  bindVoiceTo,
  clearCall,
  getVoicePlacement,
  isLive,
  markCallEnded,
  markCallStarted,
  readLastCall,
  removeSpokenText,
  sealSpokenText,
  updateSpokenText,
  useVoiceStore,
  type BoundChat,
} from "./voiceStore";

const CONNECT_TIMEOUT_MS = 15_000;
const DROPPED = "The connection dropped. Press Continue to pick it up again.";
/** Soniox accepts 20 events a minute; leave room for new ones after a reconnect. */
const MAX_PENDING_EVENTS = 10;

/**
 * Everything that belongs to one call, across reconnects. The next call gets a new one, so a late
 * callback can tell that its call is over.
 */
interface Call {
  readonly settings: VoiceSettings;
  /** Put back when this call never gets through. */
  readonly previous: ReturnType<typeof readLastCall>;
  client: OmnioVoiceClient | null;
  watcher: T3Watcher | null;
  /** When the current connection came up; null while connecting. */
  readyAt: number | null;
  /** Set from the first drop on. */
  drop: ReconnectState | null;
  retryTimer: number | null;
  /** Events reach Omnio only while connected; these wait for the connection. */
  pendingEvents: string[];
}

/** Runs the one app-wide voice call: start, stop, reconnect, mute, and move between chats. */
export class VoiceController {
  private readonly router: AppRouter;
  private call: Call | null = null;
  private readonly stopShowingSavedCalls: () => void;

  constructor(router: AppRouter) {
    this.router = router;
    this.stopShowingSavedCalls = showSavedCallOfActiveChat();
  }

  dispose(): void {
    this.stopShowingSavedCalls();
    this.stop();
  }

  // ── Start and stop ─────────────────────────────────────────────────────────────────────────────

  /** Starts a call in the chat on screen. */
  start(): void {
    void this.startCall(getActiveBoundChat());
  }

  /** Continues an ended call where it was, not in whatever chat is on screen now. */
  resume(interactionId?: string): void {
    const state = useVoiceStore.getState();
    const resumeId =
      interactionId ?? state.lastInteractionId ?? loadLastInteractionId(activeThreadId(state));
    void this.startCall(state.lastCall ? state.lastCall.boundChat : getActiveBoundChat(), resumeId);
  }

  stop(): void {
    this.endCall(null);
  }

  toggle(): void {
    if (this.call) this.stop();
    else this.start();
  }

  private async startCall(boundChat: BoundChat | null, resumeId: string | null = null) {
    const settings = loadSettings();
    if (!settings.apiKey) {
      useVoiceStore.setState({
        settingsOpen: true,
        error: "Add your Soniox API key to start.",
      });
      return;
    }

    this.stop();
    const previous = readLastCall();
    if (resumeId) {
      sealSpokenText();
    } else {
      clearCall();
      useVoiceStore.setState({ lastInteractionId: null });
    }
    useVoiceStore.setState({
      status: "connecting",
      error: null,
      lastUserTranscript: null,
      boundChat,
    });
    const call: Call = {
      settings,
      previous,
      client: null,
      watcher: null,
      readyAt: null,
      drop: null,
      retryTimer: null,
      pendingEvents: [],
    };
    this.call = call;
    await this.connect(call, resumeId);
    if (this.call !== call) return;

    // Lives as long as the call, so work that finishes during a drop is still reported after it.
    call.watcher = watchT3({
      router: this.router,
      onStateChange: (name, content) => call.client?.setState(name, content),
      onEvent: (content) => this.sendEvent(call, content),
    });
  }

  /** The user hung up (no error), or the call cannot go on. */
  private endCall(error: string | null): void {
    const call = this.call;
    if (!call) return;
    this.call = null;
    if (call.retryTimer !== null) window.clearTimeout(call.retryTimer);
    call.watcher?.stop();
    call.client?.disconnect();
    useVoiceStore.setState({
      status: error === null ? "idle" : "error",
      error,
      speaking: false,
      muted: false,
      hearing: "",
    });
    if (wasReady(call)) {
      markCallEnded();
      saveCurrentCall();
    } else {
      useVoiceStore.setState(call.previous);
    }
  }

  // ── Connection ─────────────────────────────────────────────────────────────────────────────────

  private async connect(call: Call, resumeId: string | null): Promise<void> {
    const waitingSince = { droppedAt: call.drop?.droppedAt ?? Date.now() };
    const client = new OmnioVoiceClient({
      onStatusChange: (status, detail, canRetry) => {
        if (this.call !== call || call.client !== client) return;
        this.onConnectionStatus(call, status, detail, canRetry);
      },
      onInteractionReady: (interactionId) => {
        // The computer slept meanwhile: do not turn the microphone on with nobody there.
        if (isReconnectExpired(waitingSince, Date.now())) this.endCall(DROPPED);
        else useVoiceStore.setState({ lastInteractionId: interactionId });
      },
      onUserHearing: (hearing) => useVoiceStore.setState({ hearing }),
      onUserInput: (text) => {
        useVoiceStore.setState({ lastUserTranscript: text });
        addUserMessage(text);
      },
      onAgentText: updateSpokenText,
      onAgentTextUnheard: removeSpokenText,
      onSpeakingChange: (speaking) => {
        if (this.call === call) useVoiceStore.setState({ speaking });
      },
      onToolCall: (name, args) => runTool(name, args, this.toolHost(call)),
      onUndeliveredToolResult: (name, result) => {
        // Omnio sees a call without a result as cancelled and would send the same work again.
        this.sendEvent(
          call,
          fitEventJson({
            event: "tool_finished_after_drop",
            tool: name,
            message:
              "The connection dropped while this tool ran, but it did finish. Do not call it again for the same request.",
            response: result,
          }),
        );
      },
    });
    call.client = client;
    client.setMuted(useVoiceStore.getState().muted);

    try {
      await client.connect({
        ...call.settings,
        instructions: OMNIO_INSTRUCTIONS,
        tools: OMNIO_TOOLS,
        initialState: buildState(this.router),
        recognitionTerms: buildRecognitionTerms(),
        resumeInteractionId: resumeId,
        connectTimeoutMs: CONNECT_TIMEOUT_MS,
      });
    } catch (error) {
      if (this.call !== call || call.client !== client) return;
      this.endCall(error instanceof Error ? error.message : "Could not start audio.");
    }
  }

  private onConnectionStatus(
    call: Call,
    status: OmnioConnectionStatus,
    detail: string | undefined,
    canRetry: boolean | undefined,
  ): void {
    switch (status) {
      case "connecting":
        useVoiceStore.setState({ status: call.drop ? "reconnecting" : "connecting" });
        return;
      case "ready":
        this.onReady(call);
        return;
      case "error":
        if (canRetry && this.scheduleReconnect(call, detail)) return;
        this.endCall(detail ?? "Connection error");
        return;
      case "idle":
        this.endCall(null);
    }
  }

  private onReady(call: Call): void {
    // Slept while the microphone was opening. A first call may wait longer, for the permission.
    if (call.drop && isReconnectExpired(call.drop, Date.now())) {
      this.endCall(DROPPED);
      return;
    }
    call.readyAt = Date.now();
    useVoiceStore.setState({ status: "ready", error: null });
    // The same call goes on after a reconnect, so its timer does too.
    if (call.drop) addAction("Reconnected");
    else markCallStarted();
    saveCurrentCall();
    // State sent while the socket was still opening was dropped; send all of it again.
    call.watcher?.resendState();
    for (const content of call.pendingEvents) call.client?.sendEvent("system", content);
    call.pendingEvents = [];
  }

  /** Returns false when the call should end instead. */
  private scheduleReconnect(call: Call, detail: string | undefined): boolean {
    const resumeId = useVoiceStore.getState().lastInteractionId;
    // Only a call that was up; a first connection that fails is shown to the user.
    if (!resumeId || !wasReady(call)) return false;
    const now = Date.now();
    const drop = noteDrop(call.drop, call.readyAt, now);
    const delay = nextReconnectDelay(drop, now);
    if (delay === null) return false;

    call.drop = drop;
    call.readyAt = null;
    useVoiceStore.setState({ status: "reconnecting", hearing: "" });
    sealSpokenText();
    call.retryTimer = window.setTimeout(() => {
      call.retryTimer = null;
      if (isReconnectExpired(drop, Date.now())) {
        // The computer slept: do not turn the microphone back on by itself.
        this.endCall(detail ?? DROPPED);
      } else {
        void this.connect(call, resumeId);
      }
    }, delay);
    return true;
  }

  private sendEvent(call: Call, content: string): void {
    if (this.call !== call) return;
    if (useVoiceStore.getState().status === "ready") {
      call.client?.sendEvent("system", content);
    } else {
      call.pendingEvents = [...call.pendingEvents, content].slice(-MAX_PENDING_EVENTS);
    }
  }

  /** What a tool may do to its own call. It can finish after the call, or during the next one. */
  private toolHost(call: Call): ToolHost {
    const isOver = () => this.call !== call;
    return {
      router: this.router,
      moveVoice: (chat, label) => {
        if (isOver()) throw new Error("The call is over.");
        bindVoiceTo(chat, label);
      },
      addAction: (text) => {
        if (!isOver()) addAction(text);
      },
      watchSideChat: (ref, title) => {
        if (!isOver()) call.watcher?.watchSideChat(ref, title);
      },
      mute: () => {
        if (!isOver()) this.setMuted(true);
      },
    };
  }

  // ── During a call ──────────────────────────────────────────────────────────────────────────────

  toggleMute(): void {
    this.setMuted(!useVoiceStore.getState().muted);
  }

  /** Stays on through reconnects. Only the microphone button turns the microphone on again. */
  private setMuted(muted: boolean): void {
    useVoiceStore.setState({ muted });
    this.call?.client?.setMuted(muted);
  }

  stopSpeaking(): void {
    this.call?.client?.stopAgentOutput();
  }

  // ── Which chat ─────────────────────────────────────────────────────────────────────────────────

  /** Starts a call about all chats, or moves the live one there. */
  goToAllChats(): void {
    if (this.call) this.moveCall(this.call, null);
    else void this.startCall(null);
  }

  /** Moves the call to the chat on screen. */
  moveToActiveChat(): void {
    const chat = getActiveBoundChat();
    if (this.call && chat) this.moveCall(this.call, chat);
  }

  /** Mic button of a side chat: starts a call there, moves the live call there, or ends it. */
  toggleInChat(threadId: string): void {
    if (this.call && boundThreadId() === threadId) {
      this.stop();
      return;
    }
    const chat = findBoundChat(threadId);
    if (!chat) return;
    if (this.call) this.moveCall(this.call, chat);
    else void this.startCall(chat);
  }

  /** Shows the chat voice is on. */
  openBoundChat(): void {
    const { boundChat, activeChat } = useVoiceStore.getState();
    if (getVoicePlacement() === "behind-panel" && activeChat?.threadRef) {
      useRightPanelStore.getState().setMaximized(activeChat.threadRef, false);
    } else if (boundChat) {
      void openChat(this.router, boundChat);
    }
  }

  private moveCall(call: Call, chat: BoundChat | null): void {
    bindVoiceTo(chat);
    this.sendEvent(
      call,
      JSON.stringify({
        event: "bound_chat_changed",
        reason: "user_clicked",
        thread_id: chat?.threadId ?? null,
        title: chat?.title ?? null,
        message: chat
          ? "bound_chat is now this chat; send_to_thread goes here from now on."
          : "Main mode: no chat is bound. Call switch_context before send_to_thread if the user asks for work in a chat.",
      }),
    );
  }
}

/** Whether the call got through at least once. */
function wasReady(call: Call): boolean {
  return call.readyAt !== null || call.drop !== null;
}

function boundThreadId(): string | null {
  return useVoiceStore.getState().boundChat?.threadId ?? null;
}

/**
 * Saved under the chat voice was on. An All chats call belongs to no chat (null), so it never
 * replaces the saved call of whatever chat happened to be on screen.
 */
function saveCurrentCall(): void {
  const { lastInteractionId, endedAt, durationSec, messages } = useVoiceStore.getState();
  if (!lastInteractionId) return;
  saveLastInteractionId(boundThreadId(), lastInteractionId);
  saveCall(boundThreadId(), {
    interactionId: lastInteractionId,
    endedAt: endedAt ?? Date.now(),
    durationSec,
    messages,
  });
}

/** Without a live call, each chat shows the transcript of its own last call. */
function showSavedCallOfActiveChat(): () => void {
  let shownFor: string | null | undefined = undefined;
  const show = () => {
    const state = useVoiceStore.getState();
    const threadId = activeThreadId(state);
    if (threadId === shownFor) return;
    // Also noted during a call, so its transcript stays up after it ends until the user opens
    // another chat.
    shownFor = threadId;
    if (isLive(state)) return;
    const saved = loadCall(threadId);
    clearCall();
    useVoiceStore.setState(
      saved
        ? {
            status: "idle",
            lastInteractionId: saved.interactionId,
            endedAt: saved.endedAt,
            durationSec: saved.durationSec,
            messages: saved.messages,
          }
        : { lastInteractionId: loadLastInteractionId(threadId) },
    );
  };
  show();
  return useVoiceStore.subscribe((state, previous) => {
    if (state.activeChat !== previous.activeChat) show();
  });
}
