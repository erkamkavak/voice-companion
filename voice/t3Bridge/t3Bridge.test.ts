import { describe, expect, it, vi } from "vite-plus/test";

import { OMNIO_INSTRUCTIONS } from "./prompt";
import { fitEventJson } from "./state";
import { OMNIO_TOOLS, runTool } from "./tools";

const bytes = (text: string) => new TextEncoder().encode(text).length;

describe("Soniox message limits", () => {
  it("keeps a long answer full of code and Turkish text under 4,000 bytes", () => {
    const response = 'if (a) {\n\t"değişken şöyle görünür"\n}\n'.repeat(80).slice(0, 3_000);
    expect(bytes(JSON.stringify({ event: "thread_response", response }))).toBeGreaterThan(4_000);
    const fitted = fitEventJson({ event: "thread_response", response });
    expect(bytes(fitted)).toBeLessThanOrEqual(3_900);
    const parsed = JSON.parse(fitted) as { response: string };
    expect(parsed.response.endsWith("[truncated]")).toBe(true);
    expect(parsed.response.length).toBeGreaterThan(2_000);
  });

  it("leaves a short event unchanged", () => {
    const event = { event: "thread_response", response: "Done." };
    expect(fitEventJson(event)).toBe(JSON.stringify(event));
  });

  it("stays under the 32,000 characters shared by instructions and tools", () => {
    expect(OMNIO_INSTRUCTIONS.length + JSON.stringify(OMNIO_TOOLS).length).toBeLessThan(32_000);
  });
});

describe("tool descriptions", () => {
  it("never tell the model that voice follows the screen", () => {
    const text = JSON.stringify(OMNIO_TOOLS) + OMNIO_INSTRUCTIONS;
    expect(text).not.toMatch(/follows the screen|also makes it bound_chat/i);
  });
});

describe("tools", () => {
  const host = {
    router: {} as never,
    moveVoice: vi.fn(),
    addAction: vi.fn(),
    watchSideChat: vi.fn(),
    mute: vi.fn(),
  };

  it("names only tools that exist in the instructions", () => {
    const names = OMNIO_TOOLS.map((tool) => tool.name);
    const mentioned = [...OMNIO_INSTRUCTIONS.matchAll(/`([a-z]+(?:_[a-z]+)+)[`(]/g)].map(
      (m) => m[1]!,
    );
    const notTools = ["available_chats", "bound_chat", "viewed_page", "side_of", "today_count"];
    const others = ["waiting_count", "plan_ready", "unread_result", "verbatim_words"];
    const events = [
      "dispatched_running",
      "thread_response",
      "side_thread_response",
      "needs_user_approval",
    ];
    const known = new Set([...names, ...notTools, ...others, ...events]);
    expect(mentioned.filter((name) => !known.has(name))).toEqual([]);
    expect(names).toHaveLength(15);
  });

  it("turns the microphone off when the user asks voice to stop listening", async () => {
    expect(JSON.parse(await runTool("mute_microphone", {}, host))).toMatchObject({
      microphone: "off",
    });
    expect(host.mute).toHaveBeenCalledOnce();
  });

  it("tells the model what is wrong with a call", async () => {
    await expect(runTool("send_to_thread", { prompt: " " }, host)).rejects.toThrow(
      "prompt is required.",
    );
    await expect(runTool("nope", {}, host)).rejects.toThrow('Unknown tool "nope".');
  });
});
