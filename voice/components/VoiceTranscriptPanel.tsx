import { AudioLines } from "lucide-react";

import { getVoiceController, isLive, useVoiceStore } from "../voiceStore";
import { formatDuration } from "./callParts";

function formatTime(timestampMs: number): string {
  return new Date(timestampMs).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
}

/** A tab in T3 Code's right panel, beside Files, Diff and Browser. */
export function VoiceTranscriptPanel() {
  const messages = useVoiceStore((s) => s.messages);
  const endedAt = useVoiceStore((s) => s.endedAt);
  const durationSec = useVoiceStore((s) => s.durationSec);
  const lastInteractionId = useVoiceStore((s) => s.lastInteractionId);
  const live = useVoiceStore(isLive);
  const boundChat = useVoiceStore((s) => s.boundChat);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <div className="flex items-center justify-between gap-3 border-b border-border/60 px-4 py-2.5">
        <div className="min-w-0">
          <div className="truncate text-xs font-medium text-foreground">Voice transcript</div>
          <div className="truncate text-[11px] text-muted-foreground">
            {live
              ? boundChat
                ? `Live · ${boundChat.title}`
                : "Live · All chats"
              : `${endedAt ? formatTime(endedAt) : "Just now"}${
                  durationSec !== null ? ` · ${formatDuration(durationSec)}` : ""
                }`}
          </div>
        </div>

        {!live && lastInteractionId && (
          <button
            type="button"
            onClick={() => getVoiceController()?.resume(lastInteractionId)}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-foreground px-2.5 py-1.5 text-xs font-medium text-background transition-opacity hover:opacity-85"
          >
            <AudioLines className="size-3.5" />
            <span>Continue</span>
          </button>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 text-sm">
        {messages.length === 0 ? (
          <div className="py-8 text-center text-xs text-muted-foreground">
            No voice messages in this thread yet.
          </div>
        ) : (
          messages.map((item) => {
            if (item.kind === "user") {
              return (
                <div key={item.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl bg-muted px-3.5 py-2 text-sm leading-relaxed text-foreground">
                    {item.text}
                  </div>
                </div>
              );
            }
            if (item.kind === "voice") {
              return (
                <div key={item.id} className="flex flex-col items-start gap-1">
                  <span className="text-[11px] font-medium text-muted-foreground">Omnio</span>
                  <div className="max-w-[95%] leading-relaxed text-foreground">{item.text}</div>
                </div>
              );
            }
            if (item.kind === "chat_response") {
              return (
                <div
                  key={item.id}
                  className="rounded-xl border border-border bg-muted/40 px-3.5 py-2.5 text-xs"
                >
                  <div className="mb-1 font-medium text-muted-foreground">{item.title}</div>
                  <div className="whitespace-pre-wrap leading-relaxed text-foreground/90">
                    {item.text}
                  </div>
                </div>
              );
            }
            return (
              <div
                key={item.id}
                className="self-start rounded-full border border-border/60 bg-muted/50 px-2.5 py-0.5 text-[11px] text-muted-foreground"
              >
                {item.text}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
