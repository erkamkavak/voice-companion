import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const audio = vi.hoisted(() => ({
  startMicStreamer: vi.fn(),
  ensureRunning: vi.fn(async () => {}),
  dispose: vi.fn(),
}));

vi.mock("./audioLoop", () => ({
  startMicStreamer: audio.startMicStreamer,
  PcmOutputPlayer: class {
    ensureRunning = audio.ensureRunning;
    dispose = audio.dispose;
    setSampleRate() {}
    cancel() {}
  },
}));

import { OmnioVoiceClient, type OmnioConnectConfig } from "./omnioClient";

class FakeSocket extends EventTarget {
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 1;
  sent: Array<Record<string, unknown>> = [];
  closed = false;
  constructor() {
    super();
    FakeSocket.all.push(this);
  }
  send(data: unknown) {
    if (typeof data === "string") this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close() {
    this.closed = true;
    this.readyState = 3;
  }
  receive(message: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));
  }
}

const config: OmnioConnectConfig = {
  apiKey: "test",
  voice: "Emma",
  instructions: "x",
  tools: [],
  recognitionTerms: ["t3code"],
};

function setup() {
  const onStatusChange = vi.fn();
  const onAgentTextUnheard = vi.fn();
  const client = new OmnioVoiceClient({
    onStatusChange,
    onAgentTextUnheard,
    onToolCall: async () => "",
  });
  return { client, onStatusChange, onAgentTextUnheard };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("OmnioVoiceClient", () => {
  beforeEach(() => {
    FakeSocket.all = [];
    vi.stubGlobal("WebSocket", FakeSocket);
    audio.startMicStreamer.mockReset();
    audio.ensureRunning.mockReset().mockResolvedValue(undefined);
    audio.dispose.mockReset();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("turns the microphone off when the user hangs up while it is opening", async () => {
    let openMic: (mic: unknown) => void = () => {};
    audio.startMicStreamer.mockReturnValue(new Promise((resolve) => (openMic = resolve)));
    const mic = { stop: vi.fn(), setMuted: vi.fn() };
    const { client, onStatusChange } = setup();
    await client.connect(config);
    FakeSocket.all[0]!.receive({ type: "interaction_ready", interaction_id: "i1" });
    client.disconnect();
    openMic(mic);
    await settle();
    expect(mic.stop).toHaveBeenCalledOnce();
    expect(onStatusChange).not.toHaveBeenCalledWith("ready");
  });

  it("opens no socket when the user hangs up while audio is starting", async () => {
    let start: () => void = () => {};
    audio.ensureRunning.mockReturnValue(new Promise<void>((resolve) => (start = resolve)));
    const { client } = setup();
    const connecting = client.connect(config);
    client.disconnect();
    start();
    await connecting;
    expect(FakeSocket.all).toHaveLength(0);
    expect(audio.dispose).toHaveBeenCalled();
  });

  it("stops the microphone on an error and keeps the first message", async () => {
    const mic = { stop: vi.fn(), setMuted: vi.fn() };
    audio.startMicStreamer.mockResolvedValue(mic);
    const { client, onStatusChange } = setup();
    await client.connect(config);
    const socket = FakeSocket.all[0]!;
    socket.receive({ type: "interaction_ready", interaction_id: "i1" });
    await settle();
    socket.receive({ type: "error", error_message: "Balance exhausted." });
    socket.receive({ type: "interaction_ended", reason: "server_error" });
    expect(mic.stop).toHaveBeenCalledOnce();
    expect(socket.closed).toBe(true);
    expect(onStatusChange.mock.calls.filter(([status]) => status === "error")).toEqual([
      ["error", "Balance exhausted.", false],
    ]);
  });

  it("sends the time zone and project names when creating a call", async () => {
    const { client } = setup();
    await client.connect(config);
    const socket = FakeSocket.all[0]!;
    socket.dispatchEvent(new Event("open"));
    expect(socket.sent[0]).toMatchObject({
      type: "create",
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      recognition_context: { terms: ["t3code"] },
    });
  });

  it("drops an interrupted output the user never heard", async () => {
    const { client, onAgentTextUnheard } = setup();
    await client.connect(config);
    FakeSocket.all[0]!.receive({ type: "agent_output_heard", output_index: 3, text: "" });
    expect(onAgentTextUnheard).toHaveBeenCalledWith(3);
  });

  describe("telling a lost call from a finished one", () => {
    const connected = async () => {
      const mic = { stop: vi.fn(), setMuted: vi.fn() };
      audio.startMicStreamer.mockResolvedValue(mic);
      const context = setup();
      context.client.setMuted(true);
      await context.client.connect(config);
      const socket = FakeSocket.all[0]!;
      socket.receive({ type: "interaction_ready", interaction_id: "i1" });
      await vi.waitFor(() => expect(context.onStatusChange).toHaveBeenCalledWith("ready"));
      const { onChunk } = audio.startMicStreamer.mock.calls[0]![0] as {
        onChunk: (b: ArrayBuffer) => void;
      };
      const drop = () => socket.dispatchEvent(new CloseEvent("close", { code: 1006 }));
      const last = () => context.onStatusChange.mock.calls.at(-1)!;
      return { ...context, mic, socket, onChunk, drop, last };
    };
    afterEach(() => vi.useRealTimers());

    it("allows a retry after a dropped connection and stays muted", async () => {
      const { mic, drop, last } = await connected();
      expect(mic.setMuted).toHaveBeenLastCalledWith(true);
      drop();
      expect(mic.stop).toHaveBeenCalledOnce();
      expect(last()).toEqual(["error", expect.any(String), true]);
    });

    it("allows no retry for a time limit or a refused key", async () => {
      const first = await connected();
      first.socket.receive({ type: "interaction_ended", reason: "max_duration" });
      expect(first.last()[2]).toBe(false);
      FakeSocket.all = [];
      audio.startMicStreamer.mockClear();
      const second = await connected();
      second.socket.receive({ type: "error", error_type: "unauthenticated", error_message: "No" });
      expect(second.last()).toEqual(["error", "No", false]);
    });

    it("allows no retry when the computer slept", async () => {
      const { onChunk, drop, last } = await connected();
      vi.useFakeTimers({ now: Date.now() });
      onChunk(new ArrayBuffer(2));
      vi.setSystemTime(Date.now() + 600_000);
      onChunk(new ArrayBuffer(2)); // first audio after waking
      drop();
      expect(last()[2]).toBe(false);
    });
  });

  it("hands over a tool result that could not be sent", async () => {
    let finish: (result: string) => void = () => {};
    const onUndeliveredToolResult = vi.fn();
    const client = new OmnioVoiceClient({
      onToolCall: () => new Promise((resolve) => (finish = resolve)),
      onUndeliveredToolResult,
    });
    await client.connect(config);
    const socket = FakeSocket.all[0]!;
    socket.receive({ type: "tool_call", call_id: "c1", name: "send_to_thread", arguments: "{}" });
    socket.dispatchEvent(new CloseEvent("close", { code: 1006 }));
    finish("sent");
    await settle();
    expect(onUndeliveredToolResult).toHaveBeenCalledWith("send_to_thread", "sent");
  });

  it("gives up when Soniox never answers", async () => {
    vi.useFakeTimers();
    const { client, onStatusChange } = setup();
    await client.connect({ ...config, connectTimeoutMs: 15_000 });
    vi.advanceTimersByTime(15_000);
    expect(onStatusChange).toHaveBeenLastCalledWith("error", expect.any(String), true);
    vi.useRealTimers();
  });
});
