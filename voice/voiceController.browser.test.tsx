import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { BackgroundThreadContext } from "../components/chat/backgroundThread";
import type { AppRouter } from "../router";
import type { ToolHost } from "./t3Bridge/tools/tool";

const mocks = vi.hoisted(() => ({
  mics: [] as Array<{ muted: boolean; stopped: boolean }>,
  watcher: null as null | { onEvent: (content: string) => void; stop: () => void },
  watchers: 0,
  micError: null as null | string,
  host: null as null | ToolHost,
}));

vi.mock("./audioLoop", () => ({
  startMicStreamer: async () => {
    if (mocks.micError) throw new Error(mocks.micError);
    const mic = { muted: false, stopped: false };
    mocks.mics.push(mic);
    return {
      setMuted: (next: boolean) => (mic.muted = next),
      stop: () => (mic.stopped = true),
    };
  },
  PcmOutputPlayer: class {
    async ensureRunning() {}
    dispose() {}
    setSampleRate() {}
    cancelAll() {}
  },
}));

const chat = (id: string, parentThreadId: string | null = null) => ({
  threadRef: null,
  threadId: id,
  title: id,
  projectTitle: null,
  isDraft: false,
  parentThreadId,
});

vi.mock("./t3Bridge/chats", () => ({
  getActiveBoundChat: () => chat("main"),
  findBoundChat: (id: string) => chat(id, "main"),
  openChat: () => {},
}));
vi.mock("./t3Bridge/state", () => ({
  buildState: () => ({}),
  buildRecognitionTerms: () => [],
  fitEventJson: (event: unknown) => JSON.stringify(event),
}));
vi.mock("./t3Bridge/tools", () => ({
  OMNIO_TOOLS: [],
  runTool: async (_name: string, _args: unknown, host: ToolHost) => {
    mocks.host = host;
    host.mute();
    return "{}";
  },
}));
vi.mock("./t3Bridge/watch", () => ({
  watchT3: (input: { onEvent: (content: string) => void }) => {
    mocks.watchers += 1;
    mocks.watcher = { onEvent: input.onEvent, stop: vi.fn() };
    return { stop: mocks.watcher.stop, resendState() {}, watchSideChat() {} };
  },
}));

import { VoiceButton } from "./components/VoiceButton";
import { VoiceRoot } from "./components/VoiceRoot";
import { loadCall, saveSettings } from "./storage";
import { addUserMessage, clearCall, getVoiceController, isLive, useVoiceStore } from "./voiceStore";

const RealWebSocket = window.WebSocket;
const sockets: FakeSocket[] = [];

class FakeSocket extends EventTarget {
  static readonly OPEN = 1;
  readyState = 1;
  sent: Array<Record<string, unknown>> = [];
  readonly url: string;
  readonly protocols: string | string[] | undefined;
  constructor(url: string, protocols?: string | string[]) {
    super();
    this.url = String(url);
    this.protocols = protocols;
    // The test runner has its own sockets.
    if (!String(url).includes("soniox")) {
      return new RealWebSocket(url, protocols) as unknown as FakeSocket;
    }
    sockets.push(this);
  }
  send(data: unknown) {
    if (typeof data === "string") this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close() {
    this.readyState = 3;
  }
  ready(id: string) {
    this.dispatchEvent(new Event("open"));
    this.receive({ type: "interaction_ready", interaction_id: id });
  }
  receive(message: Record<string, unknown>) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));
  }
  drop() {
    this.dispatchEvent(new CloseEvent("close", { code: 1006 }));
  }
}

const store = () => useVoiceStore.getState();
const status = () => store().status;

async function startCall() {
  getVoiceController()!.start();
  await vi.waitFor(() => expect(sockets).toHaveLength(1));
  sockets[0]!.ready("i1");
  await vi.waitFor(() => expect(status()).toBe("ready"));
}

describe("voice call", () => {
  beforeEach(() => {
    sockets.length = 0;
    mocks.mics.length = 0;
    mocks.watchers = 0;
    mocks.micError = null;
    clearCall();
    useVoiceStore.setState({ lastInteractionId: null });
    window.localStorage.clear();
    saveSettings({ apiKey: "test", voice: "Emma" });
    vi.stubGlobal("WebSocket", FakeSocket);
  });
  afterEach(() => {
    getVoiceController()?.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("resumes a dropped call, still muted, and then reports what finished meanwhile", async () => {
    await using _screen = await render(<VoiceRoot router={{} as AppRouter} />);
    await startCall();
    const startedAt = store().startedAt;
    getVoiceController()!.toggleMute();

    sockets[0]!.drop();
    expect(status()).toBe("reconnecting");
    expect(isLive(store())).toBe(true);
    expect(mocks.mics[0]!.stopped).toBe(true);
    mocks.watcher!.onEvent('{"event":"thread_response"}');

    await vi.waitFor(() => expect(sockets).toHaveLength(2), { timeout: 3_000 });
    sockets[1]!.ready("i2");
    await vi.waitFor(() => expect(status()).toBe("ready"));
    expect(sockets[1]!.sent[0]).toMatchObject({ type: "resume", interaction_id: "i1" });
    expect(sockets[1]!.sent).toContainEqual({
      type: "event",
      source: "system",
      content: '{"event":"thread_response"}',
    });
    expect(mocks.mics[1]!.muted).toBe(true);
    expect(store().startedAt).toBe(startedAt);
    expect(mocks.watchers).toBe(1);
  });

  it("does not come back after the user hangs up while reconnecting", async () => {
    await using _screen = await render(<VoiceRoot router={{} as AppRouter} />);
    await startCall();
    sockets[0]!.drop();
    getVoiceController()!.stop();
    expect(status()).toBe("idle");
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(sockets).toHaveLength(1);
    expect(mocks.mics).toHaveLength(1);
  });

  it("shows an error instead of retrying when the first connection fails", async () => {
    await using _screen = await render(<VoiceRoot router={{} as AppRouter} />);
    getVoiceController()!.start();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0]!.drop();
    expect(status()).toBe("error");
    expect(store().error).toContain("dropped");
  });

  it("keeps the microphone off when the computer slept while reconnecting", async () => {
    await using _screen = await render(<VoiceRoot router={{} as AppRouter} />);
    await startCall();
    sockets[0]!.drop();
    await vi.waitFor(() => expect(sockets).toHaveLength(2), { timeout: 3_000 });
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now + 3_600_000);
    sockets[1]!.ready("i1");
    await vi.waitFor(() => expect(status()).toBe("error"));
    expect(mocks.mics).toHaveLength(1);
    expect(store().lastInteractionId).toBe("i1");
  });

  it.each(["connection", "microphone"])(
    "keeps the last transcript when the %s of a new call fails",
    async (failing) => {
      await using _screen = await render(<VoiceRoot router={{} as AppRouter} />);
      await startCall();
      addUserMessage("Remember this");
      getVoiceController()!.stop();
      const saved = loadCall("main");

      getVoiceController()!.start();
      await vi.waitFor(() => expect(sockets).toHaveLength(2));
      expect(store().messages).toEqual([]);
      mocks.micError = "No microphone";
      if (failing === "microphone") sockets[1]!.ready("i2");
      else sockets[1]!.drop();
      await vi.waitFor(() => expect(status()).toBe("error"));
      expect(store().messages).toMatchObject([{ text: "Remember this" }]);
      expect(store().lastInteractionId).toBe("i1");
      expect(loadCall("main")).toEqual(saved);
      expect(saved?.messages).toHaveLength(1);
    },
  );

  it("does not let a slow tool of an ended call touch the next one", async () => {
    await using _screen = await render(<VoiceRoot router={{} as AppRouter} />);
    await startCall();
    sockets[0]!.receive({ type: "tool_call", call_id: "c1", name: "switch_context" });
    await vi.waitFor(() => expect(mocks.host).not.toBeNull());
    const { moveVoice, addAction, mute } = mocks.host!;
    getVoiceController()!.start();
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    sockets[1]!.ready("i2");
    await vi.waitFor(() => expect(status()).toBe("ready"));
    const before = store();
    expect(() => moveVoice(chat("other"))).toThrow("over");
    addAction("Stopped something");
    mute();
    expect(store()).toBe(before);
  });

  it("starts, moves and ends a call from a side chat's mic button", async () => {
    await using screen = await render(
      <>
        <VoiceRoot router={{} as AppRouter} />
        <BackgroundThreadContext value>
          <VoiceButton hasText={false} sideChatId="side" />
          <VoiceButton hasText={false} sideChatId={null} />
        </BackgroundThreadContext>
      </>,
    );
    await startCall();
    expect(store().boundChat?.threadId).toBe("main");
    await screen.getByRole("button", { name: "Move voice to this side chat" }).click();
    expect(store().boundChat).toMatchObject({ threadId: "side", parentThreadId: "main" });
    expect(sockets).toHaveLength(1);
    await screen.getByRole("button", { name: "End voice chat" }).first().click();
    expect(status()).toBe("idle");
    await screen.getByRole("button", { name: "Start voice chat in this side chat" }).click();
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    expect(store().boundChat?.threadId).toBe("side");
  });

  it("stops listening when asked by voice, until the user turns the microphone on", async () => {
    await using _screen = await render(<VoiceRoot router={{} as AppRouter} />);
    await startCall();
    sockets[0]!.receive({ type: "tool_call", call_id: "c1", name: "mute_microphone" });
    await vi.waitFor(() => expect(store().muted).toBe(true));
    expect(mocks.mics[0]!.muted).toBe(true);
    // Still connected, so voice can say that it is off and announce results.
    expect(status()).toBe("ready");
    expect(sockets[0]!.sent.at(-1)).toMatchObject({ type: "tool_result", call_id: "c1" });

    getVoiceController()!.toggleMute();
    expect(store().muted).toBe(false);
    expect(mocks.mics[0]!.muted).toBe(false);
  });

  it("starts the next call with the microphone on, and lets the last one go", async () => {
    await using _screen = await render(<VoiceRoot router={{} as AppRouter} />);
    await startCall();
    const first = mocks.watcher!;
    getVoiceController()!.toggleMute();
    getVoiceController()!.start();
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    expect(first.stop).toHaveBeenCalledOnce();
    expect(sockets[0]!.sent.at(-1)).toEqual({ type: "stop" });
    sockets[1]!.ready("i2");
    await vi.waitFor(() => expect(status()).toBe("ready"));
    expect(mocks.mics[1]!.muted).toBe(false);
    const sent = sockets[1]!.sent.length;
    first.onEvent('{"event":"thread_response"}');
    expect(sockets[1]!.sent).toHaveLength(sent);
  });

  it("moves to all chats and back with the shortcut and the mic button", async () => {
    await using _screen = await render(<VoiceRoot router={{} as AppRouter} />);
    await startCall();
    window.dispatchEvent(
      new KeyboardEvent("keydown", { code: "KeyU", metaKey: true, shiftKey: true, altKey: true }),
    );
    expect(store().boundChat).toBeNull();
    expect(JSON.stringify(sockets[0]!.sent.at(-1))).toContain("Main mode");
    getVoiceController()!.moveToActiveChat();
    expect(store().boundChat?.threadId).toBe("main");
    window.dispatchEvent(
      new KeyboardEvent("keydown", { code: "KeyU", metaKey: true, shiftKey: true }),
    );
    expect(status()).toBe("idle");
    expect(store().lastCall?.boundChat?.threadId).toBe("main");
  });

  it("starts a call with the key typed in settings", async () => {
    window.localStorage.clear();
    await using screen = await render(<VoiceRoot router={{} as AppRouter} />);
    getVoiceController()!.start();
    await screen.getByLabelText("Soniox API Key").fill("typed");
    expect(screen.getByText("Speed").elements()).toHaveLength(0);
    await screen.getByRole("button", { name: "New call" }).click();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    expect(sockets[0]!.protocols).toEqual(["soniox-api-key", "typed"]);
    expect(store().settingsOpen).toBe(false);
  });
});
