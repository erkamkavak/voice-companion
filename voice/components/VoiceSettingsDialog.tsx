import { X } from "lucide-react";
import { useState } from "react";

import { ALL_CHATS_SHORTCUT_LABEL, VOICE_SHORTCUT_LABEL } from "../shortcut";
import { loadLastInteractionId, loadSettings, saveSettings, type VoiceSettings } from "../storage";
import { activeThreadId, getVoiceController, isLive, useVoiceStore } from "../voiceStore";

const field =
  "w-full rounded-lg border border-input bg-background px-3 py-2 text-xs text-foreground outline-none focus:ring-1 focus:ring-ring";
const secondaryButton =
  "rounded-lg bg-muted px-2.5 py-1.5 font-medium text-foreground hover:bg-accent";

/** Changes are saved as they are typed and used from the next call on. */
export function VoiceSettingsDialog() {
  const [settings, setSettings] = useState<VoiceSettings>(() => loadSettings());
  const live = useVoiceStore(isLive);
  const lastInteractionId = useVoiceStore((s) => s.lastInteractionId);
  const viewedThreadId = useVoiceStore(activeThreadId);
  const canContinue =
    !live && (lastInteractionId ?? loadLastInteractionId(viewedThreadId)) !== null;

  const update = (patch: Partial<VoiceSettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    saveSettings(next);
  };
  const closeAnd = (startCall?: () => void) => {
    useVoiceStore.setState({ settingsOpen: false });
    if (settings.apiKey.trim()) startCall?.();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-[2px]">
      <div className="w-full max-w-sm rounded-2xl border border-border bg-popover p-4 text-popover-foreground shadow-2xl">
        <div className="mb-3 flex items-center justify-between">
          <span className="text-sm font-semibold">Soniox Omnio Voice</span>
          <button
            type="button"
            onClick={() => closeAnd()}
            className="rounded-full p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
            aria-label="Close voice settings"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="space-y-3 text-xs">
          <label className="block">
            <span className="mb-1 block text-muted-foreground">Soniox API Key</span>
            <input
              type="password"
              value={settings.apiKey}
              onChange={(e) => update({ apiKey: e.target.value })}
              placeholder="soniox_..."
              className={field}
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-muted-foreground">Voice</span>
            <input
              type="text"
              value={settings.voice}
              onChange={(e) => update({ voice: e.target.value })}
              placeholder="Emma"
              className={field}
            />
          </label>

          <div className="flex items-center justify-between gap-2 pt-2 text-[11px] text-muted-foreground">
            <span title={`${ALL_CHATS_SHORTCUT_LABEL} starts an all-chats call`}>
              {VOICE_SHORTCUT_LABEL}
            </span>
            <div className="flex items-center gap-1.5">
              {canContinue && (
                <button
                  type="button"
                  onClick={() => closeAnd(() => getVoiceController()?.resume())}
                  className={secondaryButton}
                >
                  Continue last
                </button>
              )}
              {!live && (
                <button
                  type="button"
                  onClick={() => closeAnd(() => getVoiceController()?.goToAllChats())}
                  title={`Call about all chats, not tied to the chat on screen (${ALL_CHATS_SHORTCUT_LABEL})`}
                  className={secondaryButton}
                >
                  All chats
                </button>
              )}
              <button
                type="button"
                onClick={() => closeAnd(live ? undefined : () => getVoiceController()?.start())}
                className="rounded-lg bg-foreground px-3 py-1.5 font-medium text-background hover:opacity-85"
              >
                {live ? "Done" : "New call"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
