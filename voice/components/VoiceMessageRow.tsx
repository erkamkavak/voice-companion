import { AudioLines, ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";

import { parseVoiceMessage } from "../voiceMessage";

/**
 * A message sent by voice, as a small chip instead of a full user bubble. Click to see what Omnio
 * added to it.
 */
export function VoiceMessageRow({ text }: { readonly text: string }) {
  const [expanded, setExpanded] = useState(false);
  const { transcript, details } = parseVoiceMessage(text);

  return (
    <div className="my-1.5 flex flex-col items-start">
      <button
        type="button"
        onClick={() => {
          if (details) setExpanded((v) => !v);
        }}
        className={`inline-flex max-w-full items-center gap-1.5 rounded-full border border-border/60 bg-muted/50 px-3 py-1 text-left text-xs text-muted-foreground transition-colors ${
          details ? "cursor-pointer hover:bg-muted hover:text-foreground" : "cursor-default"
        }`}
      >
        <AudioLines className="size-3 shrink-0 text-muted-foreground" />
        <span className="truncate">{transcript}</span>
        {details &&
          (expanded ? (
            <ChevronDown className="size-3 shrink-0 opacity-70" />
          ) : (
            <ChevronRight className="size-3 shrink-0 opacity-70" />
          ))}
      </button>

      {expanded && details && (
        <div className="mt-1.5 ml-2 max-w-[90%] rounded-xl border border-border/60 bg-muted/35 px-3 py-2 text-xs whitespace-pre-wrap text-muted-foreground">
          {details}
        </div>
      )}
    </div>
  );
}
