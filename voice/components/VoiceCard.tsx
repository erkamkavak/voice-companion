import {
  AudioLines,
  FileText,
  Link2,
  Maximize2,
  Mic,
  Minimize2,
  PanelRightOpen,
  Settings,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type { ReactNode } from "react";

import { useRightPanelStore } from "../../rightPanelStore";
import { deleteCall } from "../storage";
import {
  activeThreadId,
  clearCall,
  getVoiceController,
  isLive,
  useVoicePlacement,
  useVoiceStore,
} from "../voiceStore";
import {
  formatDuration,
  iconButton,
  KaraokeSpokenText,
  MuteButton,
  MutedLabel,
  useCallTimer,
  useIdleHint,
} from "./callParts";

interface VoiceCardProps {
  /** Whose composer this is: the main view's chat, or a side chat in the right panel. */
  readonly surface: "chat" | "side-chat";
  readonly threadId: string | null;
  readonly isScrolledUp?: boolean;
}

/**
 * The call, on the composer of the chat voice is on. It stays there while the call is live, also
 * when the user scrolls up. After the call it becomes a one-line transcript bar in the main chat.
 *
 * A call that belongs to no chat on screen shows in the sidebar instead: see VoiceSidebarPanel.tsx.
 */
export function VoiceCard({ surface, threadId, isScrolledUp = false }: VoiceCardProps) {
  const live = useVoiceStore(isLive);
  const isBoundHere = useVoiceStore((s) => s.boundChat?.threadId === threadId);
  const hasError = useVoiceStore((s) => s.error !== null);
  const hasMessages = useVoiceStore((s) => s.messages.length > 0);
  const minimized = useVoiceStore((s) => s.cardMinimized);
  const placement = useVoicePlacement();

  // Every open chat mounts this. A live card re-renders many times a second while voice speaks, so
  // it only exists where it shows.
  if (live) {
    if (placement !== surface || !isBoundHere) return null;
    return minimized ? <MinimizedCall /> : <FullCall surface={surface} />;
  }
  // An error stays visible while scrolled up; the plain transcript bar does not.
  const showEnded = surface === "chat" && (hasError || (hasMessages && !isScrolledUp));
  return showEnded ? <EndedCall /> : null;
}

function FullCall({ surface }: Pick<VoiceCardProps, "surface">) {
  const connecting = useVoiceStore((s) => s.status === "connecting");
  const speaking = useVoiceStore((s) => s.speaking);
  const hearing = useVoiceStore((s) => s.hearing);
  const error = useVoiceStore((s) => s.error);
  const spoken = useVoiceStore((s) => s.messages.findLast((m) => m.kind === "voice"));
  const action = useVoiceStore((s) => s.messages.findLast((m) => m.kind === "action"));
  const timer = useCallTimer();
  const idleHint = useIdleHint();

  return (
    <CardShell>
      <div className="flex items-center justify-between gap-2 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <VoiceWave />
          <span className="shrink-0 font-medium text-foreground">Omnio</span>
          <span className="shrink-0 tabular-nums text-xs text-muted-foreground">
            {timer}
            <MutedLabel />
          </span>
          <button
            type="button"
            onClick={() => getVoiceController()?.goToAllChats()}
            className="inline-flex min-w-0 items-center gap-1 rounded-md bg-muted/50 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            title="Voice is on this chat. Click to switch to All chats mode."
          >
            <Link2 className="size-3 shrink-0" />
            <span className="truncate">
              {surface === "side-chat" ? "This side chat" : "This chat"}
            </span>
          </button>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <MuteButton />
          <button
            type="button"
            onClick={() => getVoiceController()?.stopSpeaking()}
            disabled={!speaking}
            className={iconButton}
            title="Interrupt speaking"
            aria-label="Interrupt speaking"
          >
            {speaking ? <Volume2 className="size-3.5" /> : <VolumeX className="size-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => useVoiceStore.setState({ settingsOpen: true })}
            className={iconButton}
            title="Voice settings"
            aria-label="Voice settings"
          >
            <Settings className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() => useVoiceStore.setState({ cardMinimized: true })}
            className={iconButton}
            title="Minimize voice card"
            aria-label="Minimize voice card"
          >
            <Minimize2 className="size-3.5" />
          </button>
          <EndButton />
        </div>
      </div>

      <div className="max-h-56 overflow-y-auto px-4 pt-0.5 pb-3.5">
        {error && (
          <div className="mb-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </div>
        )}
        {spoken ? (
          <KaraokeSpokenText
            text={spoken.text}
            spokenChars={spoken.spokenChars}
            final={spoken.final}
          />
        ) : (
          <p className="text-sm text-muted-foreground">
            {connecting
              ? "Connecting to Soniox Omnio…"
              : (idleHint ??
                "Listening — speak naturally to pair program, steer this chat, or open files & links.")}
          </p>
        )}
        {action && (
          <div className="mt-2.5 flex items-center">
            <span className="rounded-full border border-border/60 bg-muted/60 px-2.5 py-0.5 text-[11px] text-muted-foreground">
              {action.text}
            </span>
          </div>
        )}
        {hearing && (
          <div className="mt-2.5 border-t border-border/50 pt-2.5 text-xs">
            <div className="inline-flex items-center gap-1.5 rounded-xl bg-muted px-3 py-1.5 text-foreground">
              <Mic className="size-3 shrink-0 text-muted-foreground" />
              <span>{hearing}</span>
            </div>
          </div>
        )}
      </div>
    </CardShell>
  );
}

function MinimizedCall() {
  const line = useLatestLine();
  const timer = useCallTimer();
  const idleHint = useIdleHint();
  return (
    <CompactCard
      buttons={
        <>
          <MuteButton />
          <button
            type="button"
            onClick={() => useVoiceStore.setState({ cardMinimized: false })}
            className={iconButton}
            title="Expand voice card"
            aria-label="Expand voice card"
          >
            <Maximize2 className="size-3.5" />
          </button>
          <EndButton compact />
        </>
      }
    >
      <VoiceWave />
      <span className="shrink-0 tabular-nums font-medium text-muted-foreground">
        {timer}
        <MutedLabel />
      </span>
      <span className="truncate text-foreground">{line || (idleHint ?? "Listening…")}</span>
    </CompactCard>
  );
}

/** The full transcript opens in the right panel. */
function EndedCall() {
  const error = useVoiceStore((s) => s.error);
  const durationSec = useVoiceStore((s) => s.durationSec);
  const lastInteractionId = useVoiceStore((s) => s.lastInteractionId);
  const latestLine = useLatestLine();
  const line = error ?? (latestLine || "Voice chat ended");

  const openTranscript = () => {
    const ref = useVoiceStore.getState().activeChat?.threadRef;
    if (ref) useRightPanelStore.getState().open(ref, "voice-transcript");
  };
  const dismiss = () => {
    const state = useVoiceStore.getState();
    if (state.error !== null && state.messages.length > 0) {
      useVoiceStore.setState({ error: null });
      return;
    }
    // Saved under the chat voice was on, which may not be the one on screen.
    deleteCall(
      state.lastCall ? (state.lastCall.boundChat?.threadId ?? null) : activeThreadId(state),
    );
    clearCall();
  };

  return (
    <CompactCard
      buttons={
        <>
          {lastInteractionId && (
            <button
              type="button"
              onClick={() => getVoiceController()?.resume(lastInteractionId)}
              className="inline-flex items-center gap-1 rounded-lg bg-foreground px-2 py-1 text-[11px] font-medium text-background transition-opacity hover:opacity-85"
            >
              <AudioLines className="size-3" />
              <span>Continue</span>
            </button>
          )}
          <button
            type="button"
            onClick={openTranscript}
            className="inline-flex items-center gap-1 rounded-lg bg-muted px-2 py-1 text-[11px] font-medium text-foreground hover:bg-accent"
          >
            <PanelRightOpen className="size-3" />
            <span>Open</span>
          </button>
          <button
            type="button"
            onClick={dismiss}
            className={iconButton}
            title={error ? "Dismiss error" : "Dismiss transcript"}
            aria-label={error ? "Dismiss error" : "Dismiss transcript"}
          >
            <X className="size-3.5" />
          </button>
        </>
      }
    >
      <FileText className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="shrink-0 text-muted-foreground">
        Voice{durationSec !== null ? ` · ${formatDuration(durationSec)}` : ""}
      </span>
      <span className={`truncate ${error ? "text-destructive" : "text-foreground"}`} title={line}>
        {line}
      </span>
    </CompactCard>
  );
}

/** What the user is saying, or else what voice said last. */
function useLatestLine(): string {
  return useVoiceStore(
    (s) => s.hearing || (s.messages.findLast((m) => m.kind === "voice")?.text ?? ""),
  );
}

function VoiceWave() {
  const speaking = useVoiceStore((s) => s.speaking);
  return (
    <AudioLines
      className={`size-3.5 shrink-0 text-foreground ${speaking ? "animate-pulse" : "opacity-70"}`}
    />
  );
}

function EndButton({ compact = false }: { readonly compact?: boolean }) {
  return (
    <button
      type="button"
      onClick={() => getVoiceController()?.stop()}
      className={`inline-flex items-center gap-1 rounded-lg bg-destructive/12 font-medium text-destructive transition-colors hover:bg-destructive/20 ${
        compact ? "px-2 py-1 text-[11px]" : "ml-1 px-2.5 py-1 text-xs"
      }`}
    >
      <X className={compact ? "size-3" : "size-3.5"} />
      <span>End</span>
    </button>
  );
}

function CompactCard({
  children,
  buttons,
}: {
  readonly children: ReactNode;
  readonly buttons: ReactNode;
}) {
  return (
    <CardShell compact>
      <div className="flex items-center justify-between gap-2.5 px-3 py-2 text-xs">
        <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
        <div className="flex shrink-0 items-center gap-1">{buttons}</div>
      </div>
    </CardShell>
  );
}

function CardShell({
  children,
  compact = false,
}: {
  readonly children: ReactNode;
  readonly compact?: boolean;
}) {
  return (
    <div
      className={`mb-2 overflow-hidden border border-border bg-card/95 shadow-sm backdrop-blur ${
        compact ? "rounded-xl" : "rounded-2xl"
      }`}
    >
      {children}
    </div>
  );
}
