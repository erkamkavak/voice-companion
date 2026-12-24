import { PcmOutputPlayer, startMicStreamer, type MicStreamer } from "./audioLoop";
import { SleepWatch } from "./reconnect";

const OMNIO_WS_URL = "wss://interactions-rt.soniox.com/v1/interactions-websocket";
const MAX_TOOL_RESULT_CHARS = 58_000;

export interface OmnioFunctionToolDefinition {
  readonly type: "function";
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
}

export type OmnioConnectionStatus = "idle" | "connecting" | "ready" | "error";

export interface OmnioClientCallbacks {
  /** canRetry: the call was lost, not refused or finished, so resuming it can work. */
  readonly onStatusChange?: (
    status: OmnioConnectionStatus,
    detail?: string,
    canRetry?: boolean,
  ) => void;
  readonly onInteractionReady?: (interactionId: string) => void;
  readonly onAgentText?: (
    outputIndex: number,
    fullText: string,
    spokenChars: number | null,
    final: boolean,
  ) => void;
  readonly onUserHearing?: (text: string) => void;
  readonly onUserInput?: (text: string) => void;
  /** An interrupted output of which the user heard nothing: drop its text. */
  readonly onAgentTextUnheard?: (outputIndex: number) => void;
  readonly onSpeakingChange?: (speaking: boolean) => void;
  readonly onMicLevel?: (level: number) => void;
  readonly onToolCall: (name: string, args: Record<string, unknown>) => Promise<string>;
  /** A tool finished after its connection was gone, so Omnio never got the result. */
  readonly onUndeliveredToolResult?: (name: string, result: string) => void;
}

export interface OmnioConnectConfig {
  readonly apiKey: string;
  readonly voice: string;
  readonly instructions: string;
  readonly tools: ReadonlyArray<OmnioFunctionToolDefinition>;
  /** null clears a value that a resumed interaction still remembers. */
  readonly initialState?: Record<string, string | null>;
  /** Names the user is likely to say (projects, products), for speech recognition. */
  readonly recognitionTerms?: ReadonlyArray<string>;
  readonly resumeInteractionId?: string | null;
  /** Give up when Soniox has not answered by then. */
  readonly connectTimeoutMs?: number;
}

interface OmnioServerMessage {
  readonly type: string;
  readonly interaction_id?: string;
  readonly output_sample_rate?: number;
  readonly output_index?: number;
  readonly text?: string;
  readonly final?: string;
  readonly nonfinal?: string;
  readonly audio?: string;
  readonly timestamps?: {
    readonly characters?: ReadonlyArray<string>;
    readonly character_start_times_seconds?: ReadonlyArray<number>;
  };
  readonly call_id?: string;
  readonly name?: string;
  readonly arguments?: string;
  readonly message?: string;
  readonly error_message?: string;
  readonly error_type?: string;
  readonly validation_errors?: ReadonlyArray<{
    readonly field?: string;
    readonly message?: string;
    readonly location?: string;
  }>;
  readonly reason?: string | null;
}

const END_REASON_TEXT: Record<string, string> = {
  max_duration: "The call reached its time limit. Press Continue to pick it up again.",
  context_limit_exceeded: "This conversation got too long for the voice model. Start a new call.",
  client_disconnect: "The connection dropped. Press Continue to pick the call up again.",
  client_stalled: "The connection stalled. Press Continue to pick the call up again.",
  server_error: "Soniox had a problem. Press Continue to pick the call up again.",
  server_shutdown: "Soniox restarted. Press Continue to pick the call up again.",
};

const RETRYABLE_END_REASONS = new Set(["client_disconnect", "server_error", "server_shutdown"]);

/** interaction_in_progress: Soniox has not noticed yet that the old connection is gone. */
const RETRYABLE_ERROR_TYPES = new Set([
  "interaction_in_progress",
  "limit_exceeded",
  "internal_error",
  "service_unavailable",
]);

function userTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

function stripDeliveryTags(text: string): string {
  return text.replace(/\[[^\]]*(\]\s?|$)/g, "").trim();
}

function spokenCleanedLength(
  rawText: string,
  startTimes: ReadonlyArray<number>,
  playedS: number,
): number {
  let rawSpoken = 0;
  for (let i = 0; i < startTimes.length; i += 1) {
    if ((startTimes[i] ?? Number.POSITIVE_INFINITY) <= playedS) {
      rawSpoken = i + 1;
    } else {
      break;
    }
  }
  if (rawSpoken === 0) return 0;
  const wordEnd = rawText.indexOf(" ", rawSpoken - 1);
  const rawSlice = wordEnd === -1 ? rawText : rawText.slice(0, wordEnd);
  return stripDeliveryTags(rawSlice).length;
}

export class OmnioVoiceClient {
  private ws: WebSocket | null = null;
  private mic: MicStreamer | null = null;
  private player: PcmOutputPlayer | null = null;
  private readonly callbacks: OmnioClientCallbacks;
  private readonly rawTextByIndex = new Map<number, string>();
  private readonly charStartTimesByIndex = new Map<number, number[]>();
  private interactionId: string | null = null;
  private closed = false;
  private muted = false;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly sleepWatch = new SleepWatch();

  constructor(callbacks: OmnioClientCallbacks) {
    this.callbacks = callbacks;
  }

  get currentInteractionId(): string | null {
    return this.interactionId;
  }

  async connect(config: OmnioConnectConfig): Promise<void> {
    this.closed = false;
    this.callbacks.onStatusChange?.("connecting");

    const player = new PcmOutputPlayer({
      sampleRate: 24_000,
      onPosition: (outputIndex, playedS, done) => {
        this.sendJson({
          type: "position",
          output_index: outputIndex,
          played_s: playedS,
          done,
        });
      },
      onPlaybackTick: (outputIndex, playedS, done) => {
        const raw = this.rawTextByIndex.get(outputIndex);
        if (!raw) return;
        const cleaned = stripDeliveryTags(raw);
        if (!cleaned) return;
        const times = this.charStartTimesByIndex.get(outputIndex);
        const spokenChars = done
          ? cleaned.length
          : times && times.length > 0
            ? spokenCleanedLength(raw, times, playedS)
            : null;
        this.callbacks.onAgentText?.(outputIndex, cleaned, spokenChars, done);
      },
      onSpeakingChange: (speaking) => {
        this.callbacks.onSpeakingChange?.(speaking);
      },
    });
    this.player = player;
    await player.ensureRunning();
    // The user may have hung up while audio was starting.
    if (this.closed) return;

    const ws = new WebSocket(OMNIO_WS_URL, ["soniox-api-key", config.apiKey]);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    if (config.connectTimeoutMs !== undefined) {
      this.connectTimer = setTimeout(
        () => this.end("Could not reach Soniox. Check your connection and try again.", true),
        config.connectTimeoutMs,
      );
    }

    // Without it Omnio assumes UTC, so "today" and "yesterday" can be off by a day.
    const timezone = userTimeZone();

    ws.addEventListener("open", () => {
      if (this.closed) return;
      if (config.resumeInteractionId) {
        const resumePayload: Record<string, unknown> = {
          type: "resume",
          interaction_id: config.resumeInteractionId,
        };
        if (timezone) resumePayload.timezone = timezone;
        if (config.initialState && Object.keys(config.initialState).length > 0) {
          resumePayload.initial_state = config.initialState;
        }
        this.sendJson(resumePayload);
        return;
      }
      const createPayload: Record<string, unknown> = {
        type: "create",
        model: "omnio-v1",
        voice: config.voice,
        instructions: config.instructions,
        input_audio_format: "pcm_s16le",
        input_sample_rate: 16_000,
        output_audio_format: "pcm_s16le",
        output_sample_rate: 24_000,
        return_timestamps: true,
        typing_enabled: true,
        user_events_enabled: true,
        system_events_enabled: true,
        tools: config.tools,
      };
      if (timezone) createPayload.timezone = timezone;
      if (config.recognitionTerms && config.recognitionTerms.length > 0) {
        createPayload.recognition_context = {
          general: [{ key: "domain", value: "software development in the T3 Code app" }],
          terms: config.recognitionTerms,
        };
      }
      if (config.initialState && Object.keys(config.initialState).length > 0) {
        createPayload.initial_state = config.initialState;
      }
      this.sendJson(createPayload);
    });

    ws.addEventListener("message", (event: MessageEvent<unknown>) => {
      if (this.closed || typeof event.data !== "string") return;
      let msg: OmnioServerMessage;
      try {
        msg = JSON.parse(event.data) as OmnioServerMessage;
      } catch {
        return;
      }
      void this.handleMessage(msg);
    });

    ws.addEventListener("error", () => {
      this.end("Could not reach Soniox. Check your connection and try again.", true);
    });

    ws.addEventListener("close", (event) => {
      this.end(
        event.reason ||
          (event.code === 1000
            ? null
            : "The connection dropped. Press Continue to pick the call up again."),
        event.code !== 1000,
      );
    });
  }

  private async handleMessage(msg: OmnioServerMessage): Promise<void> {
    switch (msg.type) {
      case "interaction_ready": {
        this.clearConnectTimer();
        this.interactionId = msg.interaction_id ?? null;
        if (this.interactionId) {
          this.callbacks.onInteractionReady?.(this.interactionId);
        }
        // The callback may hang up, when this came too late to turn the microphone on.
        if (this.closed) return;
        if (typeof msg.output_sample_rate === "number") {
          this.player?.setSampleRate(msg.output_sample_rate);
        }
        try {
          const mic = await startMicStreamer({
            onChunk: (pcm16) => {
              this.sleepWatch.noteAudio();
              if (this.ws?.readyState === WebSocket.OPEN) {
                this.ws.send(pcm16);
              }
            },
            onLevel: (level) => this.callbacks.onMicLevel?.(level),
          });
          // Hung up while the microphone (or its permission prompt) was opening: turn it off again.
          if (this.closed) {
            mic.stop();
            return;
          }
          this.mic = mic;
          mic.setMuted(this.muted);
          this.callbacks.onStatusChange?.("ready");
        } catch (error) {
          this.end(error instanceof Error ? error.message : "Microphone access failed.");
        }
        return;
      }

      case "user_hearing": {
        const combined = `${msg.final ?? ""}${msg.nonfinal ?? ""}`.trim();
        this.callbacks.onUserHearing?.(combined);
        return;
      }

      case "user_input": {
        this.callbacks.onUserHearing?.("");
        const text = typeof msg.text === "string" ? msg.text.trim() : "";
        if (text) {
          this.callbacks.onUserInput?.(text);
        }
        return;
      }

      case "agent_output_start": {
        if (typeof msg.output_index === "number") {
          this.rawTextByIndex.set(msg.output_index, "");
          this.charStartTimesByIndex.set(msg.output_index, []);
        }
        return;
      }

      case "agent_output_text": {
        if (typeof msg.output_index === "number" && typeof msg.text === "string") {
          const next = (this.rawTextByIndex.get(msg.output_index) ?? "") + msg.text;
          this.rawTextByIndex.set(msg.output_index, next);
          const cleaned = stripDeliveryTags(next);
          if (cleaned) this.callbacks.onAgentText?.(msg.output_index, cleaned, null, false);
        }
        return;
      }

      case "agent_output_text_end": {
        if (typeof msg.output_index === "number" && typeof msg.text === "string") {
          this.rawTextByIndex.set(msg.output_index, msg.text);
          const cleaned = stripDeliveryTags(msg.text);
          if (cleaned) this.callbacks.onAgentText?.(msg.output_index, cleaned, null, false);
        }
        return;
      }

      case "agent_output_audio": {
        if (typeof msg.output_index === "number") {
          const times = msg.timestamps?.character_start_times_seconds;
          if (Array.isArray(times) && times.length > 0) {
            const list = this.charStartTimesByIndex.get(msg.output_index) ?? [];
            for (const t of times) list.push(t);
            this.charStartTimesByIndex.set(msg.output_index, list);
          }
          if (typeof msg.audio === "string" && msg.audio.length > 0) {
            this.player?.enqueue(msg.output_index, msg.audio);
          }
        }
        return;
      }

      case "agent_output_end": {
        if (typeof msg.output_index === "number") {
          this.player?.markEnd(msg.output_index);
        }
        return;
      }

      case "agent_output_cancel": {
        if (typeof msg.output_index === "number") {
          this.player?.cancel(msg.output_index);
        }
        return;
      }

      case "agent_output_heard": {
        if (typeof msg.output_index === "number" && typeof msg.text === "string") {
          const cleaned = stripDeliveryTags(msg.text);
          if (cleaned)
            this.callbacks.onAgentText?.(msg.output_index, cleaned, cleaned.length, true);
          else this.callbacks.onAgentTextUnheard?.(msg.output_index);
        }
        return;
      }

      case "tool_call": {
        const callId = msg.call_id;
        const name = msg.name;
        if (!callId || !name) return;
        let parsedArgs: Record<string, unknown> = {};
        if (typeof msg.arguments === "string" && msg.arguments.trim().length > 0) {
          try {
            const parsed: unknown = JSON.parse(msg.arguments);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              parsedArgs = parsed as Record<string, unknown>;
            }
          } catch {
            this.sendJson({
              type: "tool_result",
              call_id: callId,
              error: "Invalid JSON arguments.",
            });
            return;
          }
        }
        try {
          const rawResult = await this.callbacks.onToolCall(name, parsedArgs);
          if (this.closed) {
            this.callbacks.onUndeliveredToolResult?.(name, rawResult);
            return;
          }
          const result =
            rawResult.length > MAX_TOOL_RESULT_CHARS
              ? `${rawResult.slice(0, MAX_TOOL_RESULT_CHARS)}\n[truncated]`
              : rawResult;
          this.sendJson({ type: "tool_result", call_id: callId, result });
        } catch (error) {
          if (this.closed) {
            this.callbacks.onUndeliveredToolResult?.(
              name,
              `Failed: ${error instanceof Error ? error.message : String(error)}`,
            );
            return;
          }
          this.sendJson({
            type: "tool_result",
            call_id: callId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      }

      case "error": {
        const validation = Array.isArray(msg.validation_errors)
          ? msg.validation_errors
              .map((v) => `${v.field || v.location || "field"}: ${v.message || "invalid"}`)
              .join("; ")
          : "";
        const base = msg.error_message || msg.message || msg.error_type || "Soniox Omnio error";
        const detail = validation ? `${base} (${validation})` : base;
        // Always fatal: Soniox closes the connection next, so stop the microphone right away.
        this.end(detail, RETRYABLE_ERROR_TYPES.has(msg.error_type ?? ""));
        return;
      }

      // The call goes on without the dropped message; say so instead of losing it silently.
      case "message_rejected":
      case "user_text_rejected":
      case "event_rejected":
      case "state_rejected": {
        console.warn(`[omnio-voice] ${msg.type}: ${msg.reason ?? ""} ${msg.message ?? ""}`);
        return;
      }

      case "interaction_ended": {
        const reason = msg.reason && msg.reason !== "client_stop" ? msg.reason : null;
        this.end(
          reason ? (END_REASON_TEXT[reason] ?? msg.message ?? reason) : null,
          reason !== null && RETRYABLE_END_REASONS.has(reason),
        );
        return;
      }
    }
  }

  /**
   * The call ended without the user hanging up. Runs once, so the first (most specific) reason
   * stays on screen, and always releases the microphone.
   */
  private end(error: string | null, canRetry = false): void {
    if (this.closed) return;
    this.closed = true;
    const slept = this.sleepWatch.sleptRecently();
    this.release();
    if (error) this.callbacks.onStatusChange?.("error", error, canRetry && !slept);
    else this.callbacks.onStatusChange?.("idle");
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) clearTimeout(this.connectTimer);
    this.connectTimer = null;
  }

  setState(name: string, content: string | null): void {
    this.sendJson({ type: "state", name, content });
  }

  sendEvent(source: "user" | "system", content: string): void {
    this.sendJson({ type: "event", source, content });
  }

  stopAgentOutput(): void {
    this.player?.cancelAll();
    this.sendJson({ type: "stop_agent_output" });
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.mic?.setMuted(muted);
  }

  disconnect(): void {
    if (this.closed) return;
    this.closed = true;
    // Ends the interaction right away; it can only be resumed once it has ended.
    this.sendJson({ type: "stop" });
    this.release();
    this.callbacks.onStatusChange?.("idle");
  }

  private release(): void {
    this.clearConnectTimer();
    this.cleanupMedia();
    if (this.ws) {
      try {
        this.ws.close(1000, "user_disconnect");
      } catch {
        // Ignore close errors.
      }
      this.ws = null;
    }
    this.rawTextByIndex.clear();
    this.charStartTimesByIndex.clear();
    this.interactionId = null;
    this.callbacks.onSpeakingChange?.(false);
  }

  private cleanupMedia(): void {
    this.mic?.stop();
    this.mic = null;
    this.player?.dispose();
    this.player = null;
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify(payload));
  }
}
