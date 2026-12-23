import { useEffect } from "react";

import type { AppRouter } from "../../router";
import { matchVoiceShortcut } from "../shortcut";
import { VoiceController } from "../voiceController";
import { setVoiceController, useVoiceStore } from "../voiceStore";
import { VoiceSettingsDialog } from "./VoiceSettingsDialog";

/** Mounted once for the whole app: the controller, its shortcuts and the settings. */
export function VoiceRoot({ router }: { readonly router: AppRouter }) {
  const settingsOpen = useVoiceStore((s) => s.settingsOpen);

  useEffect(() => {
    const controller = new VoiceController(router);
    const onKeyDown = (event: KeyboardEvent) => {
      const shortcut = matchVoiceShortcut(event);
      if (shortcut === null) return;
      event.preventDefault();
      if (shortcut === "all-chats") controller.goToAllChats();
      else controller.toggle();
    };
    setVoiceController(controller);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      setVoiceController(null);
      controller.dispose();
    };
  }, [router]);

  return settingsOpen ? <VoiceSettingsDialog /> : null;
}
