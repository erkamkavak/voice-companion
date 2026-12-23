import { describe, expect, it } from "vite-plus/test";

import { matchVoiceShortcut } from "./shortcut";

const press = (over: Partial<Parameters<typeof matchVoiceShortcut>[0]> = {}) =>
  matchVoiceShortcut({
    metaKey: true,
    ctrlKey: false,
    shiftKey: true,
    altKey: false,
    code: "KeyU",
    repeat: false,
    defaultPrevented: false,
    ...over,
  });

describe("voice shortcut", () => {
  it("starts a call in this chat, or in all chats with Option", () => {
    expect(press()).toBe("chat");
    expect(press({ altKey: true })).toBe("all-chats");
  });

  it("leaves paste as text and Cmd+U alone, and ignores a held key", () => {
    expect(press({ code: "KeyV" })).toBeNull();
    expect(press({ shiftKey: false })).toBeNull();
    expect(press({ repeat: true })).toBeNull();
  });
});
