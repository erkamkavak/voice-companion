import { describe, expect, it } from "vite-plus/test";

import { formatVoiceMessage, isVoiceMessage, parseVoiceMessage } from "./voiceMessage";

describe("voice messages", () => {
  it("puts the user's words first and the rest below", () => {
    const text = formatVoiceMessage({
      userTranscript: "fix the login thing",
      instruction: "Fix the login redirect.",
      verbatimWords: "useAuth",
    });
    expect(isVoiceMessage(text)).toBe(true);
    expect(parseVoiceMessage(text)).toEqual({
      transcript: "fix the login thing",
      details: "Fix the login redirect.\nExact terms: useAuth",
    });
  });

  it("adds nothing when there is nothing to add", () => {
    const said = { instruction: "Run the tests", verbatimWords: "tests" };
    expect(formatVoiceMessage({ ...said, userTranscript: "run the tests" })).toBe(
      "[Voice] run the tests",
    );
    expect(formatVoiceMessage({ ...said, userTranscript: null })).toBe("[Voice] Run the tests");
    expect(parseVoiceMessage("[Voice] Run the tests").details).toBeNull();
  });
});
