import { AudioLines, Globe, MicOff, PhoneOff, SlidersHorizontal, VolumeX, X } from "lucide-react";
import { useEffect, useRef } from "react";

import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import {
  activeThreadId,
  getVoiceController,
  isLive,
  useVoicePlacement,
  useVoiceStore,
} from "../voiceStore";
import {
  iconButton,
  KaraokeSpokenText,
  MuteButton,
  MutedLabel,
  useCallTimer,
  useIdleHint,
} from "./callParts";

/**
 * Whether the app itself, not a chat, has to show the call: All chats mode, voice on a chat that is
 * not on screen or is covered, or a call that failed on a page without a chat.
 */
export function useVoiceOutsideChat(): boolean {
  const live = useVoiceStore(isLive);
  const failedOffChat = useVoiceStore((s) => s.error !== null && activeThreadId(s) === null);
  const placement = useVoicePlacement();
  return live ? placement !== "chat" && placement !== "side-chat" : failedOffChat;
}

/** At the bottom of the thread sidebar. Takes its own space, so it never covers a chat. */
export function VoiceSidebarPanel() {
  if (!useVoiceOutsideChat()) return null;
  return (
    <section
      aria-label="Voice call"
      className="rounded-lg border border-border bg-card p-2.5 text-card-foreground"
    >
      <VoiceCallPanel />
    </section>
  );
}

/** Space the title bar keeps free for VoiceTitlebarButton; matches its width plus a gap. */
export const VOICE_TITLEBAR_BUTTON_SPACE = "5.25rem";

/** Next to the sidebar toggle while the sidebar is closed. Opens the same panel. */
export function VoiceTitlebarButton() {
  if (!useVoiceOutsideChat()) return null;
  return <TitlebarButton />;
}

function TitlebarButton() {
  const speaking = useVoiceStore((s) => s.speaking);
  const muted = useVoiceStore((s) => s.muted);
  const failed = useVoiceStore((s) => !isLive(s));
  const timer = useCallTimer();
  const busy = timer.endsWith("…");
  const Icon = muted ? MicOff : AudioLines;
  return (
    <Popover>
      <PopoverTrigger
        aria-label={failed ? "Voice call failed" : `Voice call, ${timer}`}
        className={`pointer-events-auto ml-1 inline-flex h-7 w-19 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-card text-xs tabular-nums transition-colors [-webkit-app-region:no-drag] hover:bg-accent ${
          muted || failed ? "text-destructive" : "text-foreground"
        }`}
      >
        <Icon className={`size-3.5 shrink-0 ${speaking || busy ? "animate-pulse" : ""}`} />
        <span>{failed ? "Failed" : busy ? "…" : timer}</span>
      </PopoverTrigger>
      <PopoverPopup align="start" padding="compact" width="md" aria-label="Voice call">
        <VoiceCallPanel />
      </PopoverPopup>
    </Popover>
  );
}

const textButton =
  "h-7 min-w-0 rounded-md px-2 text-xs font-medium whitespace-nowrap transition-colors";

function VoiceCallPanel() {
  const live = useVoiceStore(isLive);
  return live ? <LiveCall /> : <FailedCall />;
}

function LiveCall() {
  const speaking = useVoiceStore((s) => s.speaking);
  const bound = useVoiceStore((s) => s.boundChat);
  const canMoveHere = useVoiceStore(
    (s) => activeThreadId(s) !== null && activeThreadId(s) !== s.boundChat?.threadId,
  );
  const timer = useCallTimer();
  const where = bound === null ? null : bound.parentThreadId ? "Side chat" : bound.projectTitle;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex min-w-0 items-start gap-2">
        {bound === null ? (
          <Globe className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <AudioLines
            className={`mt-0.5 size-3.5 shrink-0 ${speaking ? "animate-pulse" : "text-muted-foreground"}`}
          />
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium" title={bound?.title}>
            {bound === null ? "All chats" : bound.title}
          </div>
          <div className="truncate text-[11px] text-muted-foreground">
            {"Voice · "}
            <span className="tabular-nums">{timer}</span>
            <MutedLabel />
            {where && ` · ${where}`}
          </div>
        </div>
        <button
          type="button"
          onClick={() => useVoiceStore.setState({ settingsOpen: true })}
          className={`${iconButton} -mt-1 -mr-1 shrink-0`}
          title="Voice settings"
          aria-label="Voice settings"
        >
          <SlidersHorizontal className="size-3.5" />
        </button>
      </div>

      <Caption />

      {/* Wraps in the narrowest sidebar, where the buttons do not fit on one line. */}
      <div className="flex flex-wrap items-center gap-1">
        {bound !== null && (
          <button
            type="button"
            onClick={() => getVoiceController()?.openBoundChat()}
            className={`${textButton} bg-foreground text-background hover:opacity-85`}
            title="Open the chat voice is working in"
          >
            Go back
          </button>
        )}
        {canMoveHere && (
          <button
            type="button"
            onClick={() => getVoiceController()?.moveToActiveChat()}
            className={`${textButton} bg-muted text-foreground hover:bg-accent`}
            title="Move voice to the chat on screen"
          >
            Move here
          </button>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {speaking && bound === null && (
            <button
              type="button"
              onClick={() => getVoiceController()?.stopSpeaking()}
              className={iconButton}
              title="Interrupt speaking"
              aria-label="Interrupt speaking"
            >
              <VolumeX className="size-3.5" />
            </button>
          )}
          <MuteButton />
          <button
            type="button"
            onClick={() => getVoiceController()?.stop()}
            className="inline-flex size-7 items-center justify-center rounded-lg text-destructive transition-colors hover:bg-destructive/15"
            title="End voice call"
            aria-label="End voice call"
          >
            <PhoneOff className="size-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

/** What is being said, three lines at a time, following the voice; scroll for the rest. */
function Caption() {
  const hearing = useVoiceStore((s) => s.hearing);
  const error = useVoiceStore((s) => s.error);
  const bound = useVoiceStore((s) => s.boundChat);
  const messages = useVoiceStore((s) => s.messages);
  const last = messages.at(-1);
  const idleHint = useIdleHint();
  const boxRef = useRef<HTMLDivElement>(null);

  const spoken = last?.kind === "voice" ? last : null;
  const progress = spoken
    ? spoken.final || spoken.spokenChars === null
      ? null
      : spoken.spokenChars / Math.max(1, spoken.text.length)
    : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the DOM along with the voice
  useEffect(() => {
    const box = boxRef.current;
    if (!box || progress === null) return;
    // Keep the spoken line in the middle, and never cut a line in half.
    const linePx = box.clientHeight / 3;
    const line = Math.floor((progress * box.scrollHeight) / linePx);
    if (box.scrollHeight > box.clientHeight) box.scrollTop = Math.max(0, line - 1) * linePx;
  }, [progress]);

  const text = "text-xs leading-4";
  let content;
  if (error) content = <p className={`${text} text-destructive`}>{error}</p>;
  else if (hearing) content = <p className={`${text} text-muted-foreground`}>You: {hearing}</p>;
  else if (spoken) {
    content = (
      <KaraokeSpokenText
        text={spoken.text}
        spokenChars={spoken.spokenChars}
        final={spoken.final}
        className={text}
      />
    );
  } else if (last?.kind === "user") {
    content = <p className={`${text} text-muted-foreground`}>You: {last.text}</p>;
  } else {
    content = (
      <p className={`${text} text-muted-foreground`}>
        {last
          ? last.text
          : (idleHint ??
            (bound === null
              ? "Ask what is waiting for you, or name a chat to open."
              : "Listening"))}
      </p>
    );
  }
  return (
    <div ref={boxRef} className="max-h-12 overflow-y-auto [scrollbar-width:none]">
      {content}
    </div>
  );
}

function FailedCall() {
  const error = useVoiceStore((s) => s.error);
  const lastInteractionId = useVoiceStore((s) => s.lastInteractionId);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 text-xs leading-4 text-destructive">{error}</p>
        <button
          type="button"
          onClick={() => useVoiceStore.setState({ error: null })}
          className={`${iconButton} -mt-1 -mr-1 shrink-0`}
          title="Dismiss"
          aria-label="Dismiss"
        >
          <X className="size-3.5" />
        </button>
      </div>
      {lastInteractionId && (
        <button
          type="button"
          onClick={() => getVoiceController()?.resume(lastInteractionId)}
          className={`${textButton} self-start bg-foreground text-background hover:opacity-85`}
        >
          Continue
        </button>
      )}
    </div>
  );
}
