import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  resolveThreadListRowStatus,
  threadHasUnseenCompletion,
} from "@t3tools/client-runtime/state/thread-list";
import * as Option from "effect/Option";

import { useComposerDraftStore } from "../../composerDraftStore";
import { resolveThreadOpenRoute } from "../../lib/sideChatPane";
import type { AppRouter } from "../../router";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentProjects } from "../../state/projects";
import { liveShellEnvironmentIdsAtom } from "../../state/shell";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import {
  buildThreadRouteParams,
  resolveActiveThreadRouteRef,
  resolveThreadRouteTarget,
} from "../../threadRoutes";
import { useUiStateStore } from "../../uiStateStore";
import { useVoiceStore, type BoundChat, type ActiveChat } from "../voiceStore";
import type { ScopedThreadRef } from "./t3Types";

// Reads T3 Code's chats and projects. Nothing here changes a chat.

// ── Lists ────────────────────────────────────────────────────────────────────────────────────────

export type VisibleThread = ReturnType<typeof listVisibleThreads>[number];

export function listVisibleThreads() {
  const threads = appAtomRegistry.get(environmentThreadShells.quietThreadShellsAtom);
  const liveEnvironmentIds = appAtomRegistry.get(liveShellEnvironmentIdsAtom);
  return threads.filter(
    (thread) =>
      thread.archivedAt === null &&
      isVoiceListedThread(thread.lineage) &&
      liveEnvironmentIds.has(thread.environmentId),
  );
}

/**
 * The sidebar's thread list plus side chats, which the user works in a lot. Subagents and workflow
 * steps stay hidden: the agent that spawned them reports their results.
 */
function isVoiceListedThread(lineage: {
  readonly parentThreadId: string | null;
  readonly relationshipToParent: string | null;
  readonly sideChat?: boolean | undefined;
  readonly workflowStep?: boolean | undefined;
}): boolean {
  return (
    lineage.relationshipToParent !== "subagent" &&
    lineage.workflowStep !== true &&
    (lineage.sideChat !== true || lineage.parentThreadId !== null)
  );
}

/** Last time anything happened in the chat: a message sent, or a run started or finished. */
export function threadActivityMs(thread: VisibleThread): number {
  let best = 0;
  for (const value of [
    thread.latestRun?.completedAt,
    thread.latestRun?.startedAt,
    thread.latestUserMessageAt,
    thread.createdAt,
  ]) {
    if (!value) continue;
    const ms = Date.parse(value);
    if (!Number.isNaN(ms) && ms > best) best = ms;
  }
  return best;
}

/** Visible threads, most recently active first. */
export function listThreadsByRecency(): VisibleThread[] {
  return listVisibleThreads()
    .map((thread) => ({ thread, ms: threadActivityMs(thread) }))
    .sort((a, b) => b.ms - a.ms)
    .map((entry) => entry.thread);
}

export function listLiveProjects() {
  const liveEnvironmentIds = appAtomRegistry.get(liveShellEnvironmentIdsAtom);
  return appAtomRegistry
    .get(environmentProjects.projectsAtom)
    .filter((p) => !p.archivedAt && liveEnvironmentIds.has(p.environmentId));
}

// ── Lookups ──────────────────────────────────────────────────────────────────────────────────────

export function findThreadById(threadId: string): VisibleThread | null {
  return listVisibleThreads().find((t) => String(t.id) === threadId) ?? null;
}

/** For names the user says: an exact id or title wins; among partial title matches, the most recently active chat. */
export function findThread(query: string) {
  const trimmed = query.trim();
  if (!trimmed) return null;
  const threads = listThreadsByRecency();
  const exact = threads.find((t) => String(t.id) === trimmed);
  if (exact) return exact;
  const lower = trimmed.toLowerCase();
  return (
    threads.find((t) => !isSideChat(t) && t.title.toLowerCase() === lower) ??
    threads.find((t) => t.title.toLowerCase() === lower) ??
    threads.find((t) => t.title.toLowerCase().includes(lower)) ??
    null
  );
}

export function findProject(query: string) {
  const lower = query.trim().toLowerCase();
  if (!lower) return null;
  const projects = listLiveProjects();
  return (
    projects.find((p) => String(p.id) === query.trim()) ??
    projects.find((p) => p.title.toLowerCase() === lower) ??
    projects.find((p) => p.title.toLowerCase().includes(lower)) ??
    projects.find((p) => p.workspaceRoot.toLowerCase().endsWith(`/${lower}`)) ??
    null
  );
}

/** The project's chats, most recently active first. */
export function listProjectThreads(
  project: ReturnType<typeof listLiveProjects>[number],
): VisibleThread[] {
  return listThreadsByRecency().filter(
    (t) => t.environmentId === project.environmentId && t.projectId === project.id,
  );
}

export function projectOf(thread: VisibleThread) {
  return (
    appAtomRegistry
      .get(environmentProjects.projectsAtom)
      .find((p) => p.environmentId === thread.environmentId && p.id === thread.projectId) ?? null
  );
}

export function refOf(thread: VisibleThread): ScopedThreadRef {
  return scopeThreadRef(thread.environmentId, thread.id);
}

export function workspaceFolderOf(thread: VisibleThread): string | null {
  return thread.worktreePath ?? projectOf(thread)?.workspaceRoot ?? null;
}

export function isSideChat(thread: VisibleThread): boolean {
  return thread.lineage.sideChat === true;
}

/** Title of a side chat's parent, for "side chat of <parent>" labels. */
export function sideChatParentTitle(thread: VisibleThread): string | null {
  const parentId = isSideChat(thread) ? thread.lineage.parentThreadId : null;
  if (parentId === null) return null;
  const parent = appAtomRegistry
    .get(environmentThreadShells.quietThreadShellsAtom)
    .find((t) => t.environmentId === thread.environmentId && t.id === parentId);
  return parent?.title ?? "parent chat";
}

/** The chat on screen, also when it has not reported itself yet. */
export function getViewedThreadRef(router: AppRouter): ScopedThreadRef | null {
  const reported = useVoiceStore.getState().activeChat?.threadRef ?? null;
  if (reported) return reported;
  const params = router.state.matches.at(-1)?.params ?? {};
  const target = resolveThreadRouteTarget(params);
  const draft =
    target?.kind === "draft"
      ? (useComposerDraftStore.getState().getDraftSession(target.draftId) ?? null)
      : null;
  return resolveActiveThreadRouteRef(target, draft);
}

/**
 * Where work goes when no chat is named: the bound chat, or the one on screen in All chats mode.
 * A bound chat that cannot be reached gives null, never the chat that happens to be on screen.
 */
export function findCurrentThread(router: AppRouter): VisibleThread | null {
  const { boundChat } = useVoiceStore.getState();
  if (boundChat) return findThreadById(boundChat.threadId);
  const viewedRef = getViewedThreadRef(router);
  if (!viewedRef) return null;
  const viewedKey = scopedThreadKey(viewedRef);
  return listVisibleThreads().find((t) => scopedThreadKey(refOf(t)) === viewedKey) ?? null;
}

export function requireCurrentThread(router: AppRouter): VisibleThread {
  const thread = findCurrentThread(router);
  if (thread) return thread;
  const { boundChat } = useVoiceStore.getState();
  throw new Error(
    boundChat
      ? `"${boundChat.title}" cannot be reached: it may be offline, archived, or an unsent draft. Nothing was done. Tell the user; do not use another chat instead.`
      : "No chat is open. Call switch_context with a thread first.",
  );
}

/** What the screen shows of the current chat, which may be a draft; null when it is not on screen. */
export function getCurrentActiveChat(): ActiveChat | null {
  const { boundChat, activeChat } = useVoiceStore.getState();
  return boundChat === null || boundChat.threadId === activeChat?.threadId ? activeChat : null;
}

// ── What a chat needs, and when it was active ────────────────────────────────────────────────────

/** Server visit watermark, or the local one on servers that predate visit tracking. */
function threadLastVisitedAt(thread: VisibleThread): string | null {
  if (thread.lastVisitedAt !== undefined) return thread.lastVisitedAt;
  const key = scopedThreadKey(refOf(thread));
  return useUiStateStore.getState().threadLastVisitedAtById[key] ?? null;
}

/**
 * What the chat needs from the user, the same rules as the sidebar's status dots:
 * approval, input or action requests, a failed run, a ready plan, or a finished result not yet
 * opened. null when nothing waits on the user.
 */
type ThreadAttention =
  | "approval"
  | "input"
  | "action"
  | "guest_request"
  | "failed"
  | "usage_limit"
  | "plan_ready"
  | "unread_result";

export function threadRowStatus(thread: VisibleThread) {
  return resolveThreadListRowStatus({ ...thread, lastVisitedAt: threadLastVisitedAt(thread) });
}

export function threadAttention(thread: VisibleThread): ThreadAttention | null {
  const status = threadRowStatus(thread);
  switch (status) {
    case "approval":
    case "input":
    case "action":
      return status;
    case "request":
      return "guest_request";
    case "failed":
      return "failed";
    case "limited":
      return "usage_limit";
    case "ready":
      break;
    default:
      return null;
  }
  if (thread.interactionMode === "plan" && thread.hasActionableProposedPlan) return "plan_ready";
  if (threadHasUnseenCompletion({ ...thread, lastVisitedAt: threadLastVisitedAt(thread) })) {
    return "unread_result";
  }
  return null;
}

export function localDayKey(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Short local label: "14:05" today, "yesterday 18:20", else "Dec 18". */
export function formatActivityLabel(ms: number, now = Date.now()): string | null {
  if (ms <= 0) return null;
  const date = new Date(ms);
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  if (localDayKey(ms) === localDayKey(now)) return time;
  if (localDayKey(ms) === localDayKey(now - 86_400_000)) return `yesterday ${time}`;
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function isToday(ms: number): boolean {
  return ms > 0 && localDayKey(ms) === localDayKey(Date.now());
}

// ── Messages ─────────────────────────────────────────────────────────────────────────────────────

/** How much of an answer Omnio gets to read. */
export const MAX_ANSWER_CHARS = 3_000;

export function truncate(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n[truncated]` : text;
}

export function getRecentMessages(
  ref: ScopedThreadRef,
  limit: number,
  maxCharsPerMsg: number,
): ReadonlyArray<{ readonly role: "user" | "assistant"; readonly text: string }> {
  const detail = appAtomRegistry.get(environmentThreadDetails.stateAtom(ref));
  if (Option.isNone(detail.data)) return [];
  return detail.data.value.messages
    .filter((m) => (m.role === "user" || m.role === "assistant") && m.text.trim().length > 0)
    .slice(-limit)
    .map((m) => ({
      role: m.role as "user" | "assistant",
      text: m.text.trim().slice(0, maxCharsPerMsg),
    }));
}

export interface Answer {
  readonly id: string;
  readonly runId: string | null;
  readonly text: string;
  /** False while more of it can still come: the run goes on, or its last words are on their way. */
  readonly final: boolean;
}

export function getLastAnswer(ref: ScopedThreadRef): Answer | null {
  const detail = appAtomRegistry.get(environmentThreadDetails.stateAtom(ref));
  if (Option.isNone(detail.data)) return null;
  const { messages, runs } = detail.data.value;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg && msg.role === "assistant" && msg.text.trim().length > 0) {
      const run = runs.find((r) => r.id === msg.runId);
      return {
        id: String(msg.id),
        runId: msg.runId ?? null,
        text: msg.text.trim(),
        final: !msg.streaming && run?.completedAt !== null,
      };
    }
  }
  return null;
}

/** Messages load on demand; gives up quietly after the timeout. */
export function waitForMessages(ref: ScopedThreadRef, timeoutMs = 2_500): Promise<void> {
  const existing = appAtomRegistry.get(environmentThreadDetails.stateAtom(ref));
  if (Option.isSome(existing.data)) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      unsub();
      resolve();
    };
    const timer = window.setTimeout(done, timeoutMs);
    const unsub = appAtomRegistry.subscribe(environmentThreadDetails.stateAtom(ref), () => {
      const next = appAtomRegistry.get(environmentThreadDetails.stateAtom(ref));
      if (Option.isSome(next.data)) done();
    });
  });
}

// ── Voice's chat ─────────────────────────────────────────────────────────────────────────────────

export function toBoundChat(thread: VisibleThread): BoundChat {
  return {
    threadRef: refOf(thread),
    threadId: String(thread.id),
    title: thread.title,
    projectTitle: projectOf(thread)?.title ?? null,
    isDraft: false,
    parentThreadId: isSideChat(thread) ? thread.lineage.parentThreadId : null,
  };
}

export function findBoundChat(threadId: string): BoundChat | null {
  const thread = findThreadById(threadId);
  return thread ? toBoundChat(thread) : null;
}

/** The chat on screen, which may be a draft that is not on the server yet. */
export function getActiveBoundChat(): BoundChat | null {
  const { activeChat } = useVoiceStore.getState();
  if (!activeChat?.threadId) return null;
  return {
    threadRef: activeChat.threadRef,
    threadId: activeChat.threadId,
    title: activeChat.threadTitle ?? (activeChat.isDraft ? "New chat" : "Active chat"),
    projectTitle: activeChat.projectTitle,
    isDraft: activeChat.isDraft,
    // A side chat can also be open in the main view.
    parentThreadId: findBoundChat(activeChat.threadId)?.parentThreadId ?? null,
  };
}

// ── Opening a chat on screen ─────────────────────────────────────────────────────────────────────

/** A side chat opens as a tab beside its parent. */
export async function openThread(router: AppRouter, thread: VisibleThread): Promise<void> {
  await openRef(router, resolveThreadOpenRoute(refOf(thread), thread, false));
}

export async function openChat(router: AppRouter, chat: BoundChat): Promise<void> {
  const thread = findThreadById(chat.threadId);
  if (thread) await openThread(router, thread);
  else if (chat.threadRef) await openRef(router, chat.threadRef);
}

async function openRef(
  router: AppRouter,
  route: Parameters<typeof buildThreadRouteParams>[0],
): Promise<void> {
  await router.navigate({
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(route),
  });
}
