import { Mic, MicOff } from "lucide-react";
import { useEffect, useState } from "react";

import { getVoiceController, useVoiceStore } from "../voiceStore";

function formatTimer(totalSec: number): string {
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

/** "2m 5s", for a call that has ended. */
export function formatDuration(totalSec: number): string {
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins === 0) return `${secs}s`;
  return `${mins}m ${secs}s`;
}

/** Call time, or what the connection is doing when there is none to show. */
export function useCallTimer(): string {
  const status = useVoiceStore((s) => s.status);
  const startedAt = useVoiceStore((s) => s.startedAt);
  const [elapsedSec, setElapsedSec] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one-second clock while a call is up
  useEffect(() => {
    if (status !== "ready" || startedAt === null) return;
    const update = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    update();
    const id = window.setInterval(update, 1000);
    return () => window.clearInterval(id);
  }, [status, startedAt]);
  if (status === "reconnecting") return "Reconnecting…";
  return status === "connecting" ? "Connecting…" : formatTimer(elapsedSec);
}

export function KaraokeSpokenText({
  text,
  spokenChars,
  final,
  className = "text-sm leading-relaxed",
}: {
  readonly text: string;
  readonly spokenChars: number | null;
  readonly final: boolean;
  readonly className?: string;
}) {
  const revealCount =
    final || spokenChars === null ? text.length : Math.max(0, Math.min(text.length, spokenChars));
  const spokenPart = text.slice(0, revealCount);
  const upcomingPart = text.slice(revealCount);

  return (
    <p className={className}>
      {spokenPart && <span className="text-foreground">{spokenPart}</span>}
      {upcomingPart && <span className="text-muted-foreground/45">{upcomingPart}</span>}
    </p>
  );
}

export const iconButton =
  "inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40";

/** Next to the call time, so a call that hears nothing never looks like one that does. */
export function MutedLabel() {
  const muted = useVoiceStore((s) => s.muted);
  return muted ? <span className="text-destructive"> · Mic off</span> : null;
}

/** Shown before anything has been said. */
export function useIdleHint(): string | null {
  const muted = useVoiceStore((s) => s.muted);
  return muted ? "The microphone is off. Press its button to talk." : null;
}

/** The one way to stop voice listening and to start it again. Omnio can only press it to mute. */
export function MuteButton() {
  const muted = useVoiceStore((s) => s.muted);
  return (
    <button
      type="button"
      onClick={() => getVoiceController()?.toggleMute()}
      className={
        muted
          ? "inline-flex size-7 items-center justify-center rounded-lg bg-destructive/15 text-destructive"
          : iconButton
      }
      title={muted ? "Unmute microphone" : "Mute microphone"}
      aria-label={muted ? "Unmute microphone" : "Mute microphone"}
    >
      {muted ? <MicOff className="size-3.5" /> : <Mic className="size-3.5" />}
    </button>
  );
}
