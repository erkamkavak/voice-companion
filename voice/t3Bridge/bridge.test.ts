import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const t3 = vi.hoisted(() => ({
  values: new Map<unknown, unknown>(),
  listeners: new Map<unknown, Set<() => void>>(),
  commands: [] as Array<{ command: unknown; input: Record<string, unknown> }>,
  failing: null as unknown,
}));
vi.mock("../../rpc/atomRegistry", () => ({
  appAtomRegistry: {
    get: (atom: unknown) => t3.values.get(atom),
    subscribe: (atom: unknown, listener: () => void) => {
      const listeners = t3.listeners.get(atom) ?? new Set();
      t3.listeners.set(atom, listeners.add(listener));
      return () => listeners.delete(listener);
    },
  },
}));
vi.mock("@t3tools/client-runtime/state/runtime", async (original) => ({
  ...(await original<object>()),
  runAtomCommand: async (
    _registry: unknown,
    command: unknown,
    { input }: { input: Record<string, unknown> },
  ) => {
    t3.commands.push({ command, input });
    return { _tag: t3.failing === command ? "Failure" : "Success" };
  },
}));

import { useComposerDraftStore } from "../../composerDraftStore";
import { environmentProjects } from "../../state/projects";
import { liveShellEnvironmentIdsAtom } from "../../state/shell";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import { useVoiceStore, type ActiveChat, type BoundChat } from "../voiceStore";
import { runTool } from "./tools";
import { watchT3 } from "./watch";

const ref = (id: string) => scopeThreadRef(EnvironmentId.make("env"), ThreadId.make(id));
const run = (runId: string, status: string) => ({
  runId,
  status,
  startedAt: "2026-12-23T10:00:00Z",
  completedAt: status === "running" ? null : "2026-12-23T10:05:00Z",
});
const thread = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  environmentId: "env",
  projectId: "p",
  title: `Chat ${id}`,
  archivedAt: null,
  createdAt: "2026-12-20T10:00:00Z",
  latestUserMessageAt: null,
  lastVisitedAt: "2026-12-23T11:00:00Z",
  latestRun: run(`run-${id}`, "completed"),
  lineage: { parentThreadId: null, relationshipToParent: null, sideChat: false },
  worktreePath: null,
  modelSelection: { instanceId: "codex", model: "gpt" },
  runtimeMode: "full-access",
  interactionMode: "default",
  runtime: null,
  pendingBackgroundTasks: [],
  source: { pendingRuntimeRequest: null },
  ...over,
});
const setThreads = (...threads: unknown[]) => {
  t3.values.set(environmentThreadShells.quietThreadShellsAtom, threads);
  fire(environmentThreadShells.quietThreadShellsAtom);
};
const setMessages = (id: string, messages: unknown[], runs: unknown[] = []) => {
  const atom = environmentThreadDetails.stateAtom(ref(id));
  t3.values.set(atom, { data: Option.some({ messages, runs }) });
  fire(atom);
};
const fire = (atom: unknown) => {
  for (const listener of [...(t3.listeners.get(atom) ?? [])]) listener();
};
const answer = (id: string, runId: string, text: string, streaming = false) => ({
  id,
  runId,
  role: "assistant",
  text,
  streaming,
});

const router = {
  state: { location: { pathname: "/" }, matches: [{ params: {} }] },
  navigate: async () => {},
  subscribe: () => () => {},
} as never;
const host = {
  router,
  moveVoice: vi.fn(),
  addAction: vi.fn(),
  watchSideChat: vi.fn(),
  mute: vi.fn(),
};
const sendDraft = vi.fn(async (_prompt: string) => {});
const bind = (id: string, over: Partial<BoundChat> = {}) =>
  useVoiceStore.setState({
    boundChat: {
      threadRef: ref(id),
      threadId: id,
      title: `Chat ${id}`,
      projectTitle: null,
      isDraft: false,
      ...over,
    },
  });
const view = (id: string) =>
  useVoiceStore.setState({
    activeChat: { threadRef: ref(id), threadId: id, projectCwd: "/other" } as ActiveChat,
    activeChatActions: { sendDraft, getModelSelection: () => null },
  });
const sentCommands = () =>
  t3.commands.map(({ command, input }) => [
    Object.entries(threadEnvironment).find(([, value]) => value === command)?.[0],
    input.runtimeMode,
  ]);

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-12-23T12:00:00Z") });
  vi.stubGlobal("window", globalThis);
  t3.values.clear();
  t3.listeners.clear();
  t3.commands.length = 0;
  t3.failing = null;
  t3.values.set(liveShellEnvironmentIdsAtom, new Set(["env"]));
  t3.values.set(environmentProjects.projectsAtom, [
    { id: "p", environmentId: "env", title: "shop", workspaceRoot: "/shop", archivedAt: null },
  ]);
  setThreads(thread("a"), thread("b"));
  setMessages("a", []);
  setMessages("b", []);
  useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });
  useVoiceStore.setState({ boundChat: null, activeChat: null, lastUserTranscript: null });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("access mode", () => {
  beforeEach(() => {
    bind("a");
    view("b");
    useComposerDraftStore.getState().setRuntimeMode(ref("a"), "approval-required");
  });

  it("applies a new pick before sending, also in a chat that is not on screen", async () => {
    await runTool("send_to_thread", { prompt: "Go" }, host);
    expect(sentCommands()).toEqual([
      ["setRuntimeMode", "approval-required"],
      ["startTurn", "approval-required"],
    ]);
  });

  it("sends nothing when the pick cannot be applied", async () => {
    t3.failing = threadEnvironment.setRuntimeMode;
    await expect(runTool("send_to_thread", { prompt: "Go" }, host)).rejects.toThrow("access mode");
    expect(sentCommands()).toEqual([["setRuntimeMode", "approval-required"]]);
  });

  it("carries over to side lookups and new chats", async () => {
    await runTool("launch_side_thread", { prompt: "Look" }, host);
    setThreads(thread("a"));
    await runTool("new_chat", { project: "shop", prompt: "Start" }, host);
    expect(sentCommands()).toEqual([
      ["forkSideChat", undefined],
      ["setRuntimeMode", "approval-required"],
      ["startTurn", "approval-required"],
      ["startTurn", "approval-required"],
    ]);
  });

  it("is left alone without a new pick", async () => {
    bind("b");
    await runTool("send_to_thread", { prompt: "Go" }, host);
    expect(sentCommands()).toEqual([["startTurn", "full-access"]]);
  });
});

describe("a bound chat that went offline", () => {
  it("never makes voice act on the chat on screen instead", async () => {
    bind("a");
    view("b");
    setThreads(thread("a", { environmentId: "offline" }), thread("b"));
    for (const [name, args] of [
      ["stop_thread", {}],
      ["launch_side_thread", { prompt: "Look" }],
      ["send_to_thread", { prompt: "Go" }],
      ["get_session_context", {}],
      ["read_file_snippet", { relative_path: "a.ts" }],
    ] as const) {
      await expect(runTool(name, args, host)).rejects.toThrow();
    }
    expect(t3.commands).toEqual([]);
  });

  it("still lets All chats mode stop the chat on screen", async () => {
    view("b");
    await runTool("stop_thread", {}, host);
    expect(t3.commands[0]?.input.threadId).toBe("b");
  });
});

describe("a message to an unsent draft", () => {
  const setDraft = (promotedTo: unknown) =>
    useComposerDraftStore.setState({
      draftThreadsByThreadKey: { d1: { threadId: "draft", promotedTo } as never },
    });

  it("is not reported as started when the composer refused it", async () => {
    bind("draft", { isDraft: true });
    view("draft");
    setDraft(null);
    await expect(runTool("send_to_thread", { prompt: "Go" }, host)).rejects.toThrow("did not send");
  });

  it.each([
    ["was sent", () => setDraft(ref("draft"))],
    ["is already open", () => useComposerDraftStore.setState({ draftThreadsByThreadKey: {} })],
  ])("is reported as started when the chat %s", async (_state, send) => {
    bind("draft", { isDraft: true });
    view("draft");
    setDraft(null);
    sendDraft.mockImplementationOnce(async () => void send());
    expect(JSON.parse(await runTool("send_to_thread", { prompt: "Go" }, host))).toMatchObject({
      status: "dispatched_running",
    });
  });
});

describe("reporting answers", () => {
  const events: Array<Record<string, unknown>> = [];
  let stop = () => {};
  const watch = () => {
    events.length = 0;
    stop = watchT3({
      router,
      onStateChange: () => {},
      onEvent: (content) => events.push(JSON.parse(content) as Record<string, unknown>),
    }).stop;
  };
  const running = [{ id: "r2", completedAt: null }];
  const done = [{ id: "r2", completedAt: "2026-12-23T12:00:00Z" }];
  afterEach(() => stop());

  it("waits for the whole answer, once", async () => {
    bind("a");
    watch();
    // The first words arrive before the chat list knows that the run started, and the end of the
    // run before the last words.
    setMessages("a", [answer("m", "r2", "The bug", true)], running);
    setThreads(thread("a", { latestRun: run("r2", "running") }), thread("b"));
    setThreads(thread("a", { latestRun: run("r2", "completed") }), thread("b"));
    setMessages("a", [answer("m", "r2", "The bug is", true)], done);
    expect(events).toEqual([]);
    setMessages("a", [answer("m", "r2", "The bug is fixed.")], done);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(events).toEqual([
      expect.objectContaining({ event: "thread_response", response: "The bug is fixed." }),
    ]);
  });

  it("reports an answer that was being written when voice moved to the chat", () => {
    setThreads(thread("a", { latestRun: run("r2", "running") }), thread("b"));
    setMessages("a", [answer("m", "r2", "Half", true)], running);
    bind("a");
    watch();
    setMessages("a", [answer("m", "r2", "Half and half.")], done);
    setThreads(thread("a", { latestRun: run("r2", "completed") }), thread("b"));
    expect(events).toEqual([expect.objectContaining({ response: "Half and half." })]);
  });

  it("says so when the bound chat fails without an answer", async () => {
    setMessages("a", [answer("old", "r1", "Earlier")]);
    bind("a");
    watch();
    setThreads(thread("a", { latestRun: run("r2", "running") }), thread("b"));
    setThreads(thread("a", { latestRun: run("r2", "failed") }), thread("b"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(events).toEqual([
      expect.objectContaining({ event: "thread_finished", status: "failed" }),
    ]);
  });
});
