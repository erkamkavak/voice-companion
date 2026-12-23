import { AudioLines } from "lucide-react";
import { type MouseEvent, use } from "react";

import { BackgroundThreadContext } from "../../components/chat/backgroundThread";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { getVoiceController, isLive, useVoiceStore } from "../voiceStore";
import { VOICE_SHORTCUT_LABEL } from "../shortcut";

/**
 * Native waveform button integrated into T3 Code's ChatComposer footer.
 * Shown when the composer is empty (or while its voice call is live) in the main chat and in side
 * chats. Subagent panes and pop-out windows have none: there is one app-wide call.
 */
export function VoiceButton({
  hasText,
  sideChatId,
}: {
  readonly hasText: boolean;
  /** Set when this composer belongs to a side chat. */
  readonly sideChatId: string | null;
}) {
  const inBackground = use(BackgroundThreadContext);
  const inMainWindow = useOwnerWindow() === window;
  if (!inMainWindow) return null;
  if (!inBackground) return <MainChatVoiceButton hasText={hasText} />;
  return sideChatId === null ? null : (
    <SideChatVoiceButton hasText={hasText} threadId={sideChatId} />
  );
}

function SideChatVoiceButton({
  hasText,
  threadId,
}: {
  readonly hasText: boolean;
  readonly threadId: string;
}) {
  const live = useVoiceStore(isLive);
  const liveHere = useVoiceStore((s) => isLive(s) && s.boundChat?.threadId === threadId);
  if (hasText && !liveHere) return null;
  return (
    <WaveformButton
      live={liveHere}
      label={
        liveHere
          ? "End voice chat"
          : live
            ? "Move voice to this side chat"
            : "Start voice chat in this side chat"
      }
      onClick={() => getVoiceController()?.toggleInChat(threadId)}
    />
  );
}

function MainChatVoiceButton({ hasText }: { readonly hasText: boolean }) {
  const live = useVoiceStore(isLive);
  if (hasText && !live) return null;

  const handleClick = (event: MouseEvent) => {
    const controller = getVoiceController();
    // Alt/Option-click starts an all-chats call instead of one tied to this chat.
    if (event.altKey && !live) controller?.goToAllChats();
    else controller?.toggle();
  };

  return (
    <WaveformButton
      live={live}
      label={live ? "End voice chat" : "Start voice chat"}
      hint={
        live
          ? ` (${VOICE_SHORTCUT_LABEL})`
          : ` (${VOICE_SHORTCUT_LABEL}) · Option-click: all chats · Right-click: settings`
      }
      onClick={handleClick}
    />
  );
}

function WaveformButton({
  live,
  label,
  hint = "",
  onClick,
}: {
  readonly live: boolean;
  readonly label: string;
  readonly hint?: string;
  readonly onClick: (event: MouseEvent) => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      onContextMenu={(e) => {
        e.preventDefault();
        useVoiceStore.setState({ settingsOpen: true });
      }}
      title={`${label}${hint}`}
      aria-label={label}
      className={`inline-flex size-8 shrink-0 items-center justify-center rounded-full transition-colors ${
        live
          ? "bg-foreground text-background hover:opacity-85"
          : "text-muted-foreground hover:bg-accent hover:text-foreground"
      }`}
    >
      <AudioLines className={`size-4 ${live ? "animate-pulse" : ""}`} />
    </button>
  );
}
