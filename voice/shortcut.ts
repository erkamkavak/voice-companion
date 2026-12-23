/** Cmd/Ctrl+Shift+V is "Paste as Text" in the Edit menu, so voice uses U. */
export const VOICE_SHORTCUT_LABEL = "Cmd/Ctrl+Shift+U";
export const ALL_CHATS_SHORTCUT_LABEL = "Cmd/Ctrl+Alt+Shift+U";

/** "chat": call in the chat on screen. "all-chats": call about all chats. */
export function matchVoiceShortcut(
  event: Pick<
    KeyboardEvent,
    "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "code" | "repeat" | "defaultPrevented"
  >,
): "chat" | "all-chats" | null {
  if (event.repeat || event.defaultPrevented) return null;
  if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.code !== "KeyU") return null;
  return event.altKey ? "all-chats" : "chat";
}
