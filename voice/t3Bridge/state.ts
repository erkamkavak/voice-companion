import { useRightPanelStore, selectSelectedRightPanelSurface } from "../../rightPanelStore";
import type { AppRouter } from "../../router";
import {
  resolveBackgroundThreadRequest,
  resolveBackgroundThreadRunStatus,
} from "../../components/backgroundThreadAnnouncement";
import { activeThreadId, getVoicePlacement, useVoiceStore } from "../voiceStore";
import {
  findThreadById,
  formatActivityLabel,
  getRecentMessages,
  getViewedThreadRef,
  isSideChat,
  isToday,
  listLiveProjects,
  listThreadsByRecency,
  localDayKey,
  projectOf,
  refOf,
  sideChatParentTitle,
  threadActivityMs,
  threadAttention,
  threadRowStatus,
} from "./chats";

const MAX_STATE_UTF8_BYTES = 3_500;
/** Soniox silently drops an event over 4,000 bytes, so the user would never hear of it. */
const MAX_EVENT_UTF8_BYTES = 3_900;
const MAX_RECOGNITION_CHARS = 4_000;
const utf8Encoder = new TextEncoder();

// What Omnio always knows. It keeps one current value per name, so sending a new one replaces the old.

export type StateName = "available_chats" | "bound_chat" | "viewed_page";

export function buildState(router: AppRouter): Record<StateName, string | null> {
  return {
    available_chats: buildAvailableChats(),
    viewed_page: buildViewedPage(router),
    // An explicit null: a resumed call still remembers the chat it was bound to before.
    bound_chat: toJson(describeBoundChat()),
  };
}

function toJson(value: object | null): string | null {
  return value === null ? null : JSON.stringify(value);
}

/**
 * Chat index for the voice model: most recently active first, with a local time label and what
 * each chat needs from the user. Chats that need the user are always kept when the list is cut to
 * fit the state size limit.
 */
function buildAvailableChats(): string {
  const threads = listThreadsByRecency();
  const boundId = useVoiceStore.getState().boundChat?.threadId ?? null;
  const viewedId = activeThreadId(useVoiceStore.getState());

  const rows = threads.map((t) => {
    const ms = threadActivityMs(t);
    return { thread: t, ms, attention: threadAttention(t) };
  });
  const waitingCount = rows.filter((r) => r.attention !== null).length;
  const todayCount = rows.filter((r) => isToday(r.ms)).length;

  const build = (limit: number, titleChars: number) => {
    const waiting = rows.filter((r) => r.attention !== null).slice(0, limit);
    const picked = new Set(waiting.map((r) => r.thread));
    for (const row of rows) {
      if (picked.size >= limit) break;
      picked.add(row.thread);
    }
    return {
      today: localDayKey(Date.now()),
      count: threads.length,
      today_count: todayCount,
      waiting_count: waitingCount,
      chats: rows
        .filter((r) => picked.has(r.thread))
        .map(({ thread: t, ms, attention }) => ({
          id: t.id,
          title: t.title.slice(0, titleChars),
          project: projectOf(t)?.title ?? null,
          status: threadRowStatus(t),
          last: formatActivityLabel(ms),
          ...(isSideChat(t)
            ? { side_of: (sideChatParentTitle(t) ?? "").slice(0, titleChars) }
            : {}),
          ...(attention ? { needs: attention } : {}),
          ...(String(t.id) === boundId ? { bound: true } : {}),
          ...(String(t.id) === viewedId ? { viewed: true } : {}),
        })),
    };
  };

  for (const [limit, titleChars] of [
    [20, 50],
    [14, 40],
    [10, 32],
    [6, 28],
  ] as const) {
    const index = build(limit, titleChars);
    if (fitsState(index)) return JSON.stringify(index);
  }
  return JSON.stringify({ count: threads.length, waiting_count: waitingCount, chats: [] });
}

/** The chat voice works in. Also returned by the tools that move voice to another chat. */
export function describeBoundChat(): Record<string, unknown> | null {
  const { boundChat, activeChat } = useVoiceStore.getState();
  if (!boundChat) return null;

  const thread = findThreadById(boundChat.threadId);
  const project = thread ? projectOf(thread) : null;
  // A draft is not on the server yet: what is on screen is all there is to know.
  const screen = activeChat?.threadId === boundChat.threadId ? activeChat : null;
  const ref = thread ? refOf(thread) : (boundChat.threadRef ?? screen?.threadRef ?? null);

  const info = {
    threadId: boundChat.threadId,
    title: thread?.title ?? screen?.threadTitle ?? boundChat.title,
    project: project?.title ?? screen?.projectTitle ?? boundChat.projectTitle,
    status: thread ? resolveBackgroundThreadRunStatus(thread) : (screen?.phase ?? "idle"),
    workspacePath: thread?.worktreePath ?? project?.workspaceRoot ?? screen?.projectCwd ?? null,
    branch: thread?.branch ?? screen?.branch ?? null,
    isDraft: thread ? false : boundChat.isDraft,
    provider: thread?.modelSelection?.instanceId ?? screen?.provider ?? null,
    model: thread?.modelSelection?.model ?? screen?.model ?? null,
    pendingRequest: thread ? resolveBackgroundThreadRequest(thread).request : null,
    ...(thread && isSideChat(thread) ? { sideChatOf: sideChatParentTitle(thread) } : {}),
    onScreen: getVoicePlacement() !== "elsewhere",
  };

  const recentMessages = (limit: number, chars: number) => {
    const loaded = ref ? getRecentMessages(ref, limit, chars) : [];
    if (loaded.length > 0) return loaded;
    return (screen?.recentMessages ?? [])
      .slice(-limit)
      .map((m) => ({ role: m.role, text: m.text.slice(0, chars) }));
  };
  for (const [limit, chars] of [
    [6, 360],
    [4, 280],
    [3, 200],
    [2, 160],
  ] as const) {
    const full = { ...info, recentMessages: recentMessages(limit, chars) };
    if (fitsState(full)) return full;
  }
  const { threadId, title, project: projectTitle, status } = info;
  return fitsState(info) ? info : { threadId, title, project: projectTitle, status };
}

function buildViewedPage(router: AppRouter): string {
  const pathname = router.state.location.pathname;
  const { activeChat, boundChat } = useVoiceStore.getState();
  const boundId = boundChat?.threadId ?? null;
  const viewedRef = getViewedThreadRef(router);

  const selectedSurface = viewedRef
    ? selectSelectedRightPanelSurface(useRightPanelStore.getState().byThreadKey, viewedRef)
    : null;

  const rightPanel =
    selectedSurface === null
      ? null
      : selectedSurface.kind === "file"
        ? {
            kind: "file",
            relativePath: selectedSurface.relativePath,
            revealLine: selectedSurface.revealLine,
          }
        : { kind: selectedSurface.kind };

  const viewedThreadId = activeChat?.threadId ?? (viewedRef ? String(viewedRef.threadId) : null);
  const payload = {
    pathname,
    isChatPage: activeChat !== null || viewedRef !== null,
    mode: boundId === null ? "main_unbound" : "chat_bound",
    sameAsBound: boundId !== null && viewedThreadId === boundId,
    threadId: viewedThreadId,
    threadTitle: activeChat?.threadTitle?.slice(0, 80) ?? null,
    project: activeChat?.projectTitle ?? null,
    branch: activeChat?.branch ?? null,
    isDraft: activeChat?.isDraft ?? false,
    status: activeChat?.phase ?? null,
    rightPanel,
  };

  const { isChatPage, sameAsBound, threadId } = payload;
  return JSON.stringify(
    fitsState(payload) ? payload : { pathname, isChatPage, sameAsBound, threadId },
  );
}

// ── Size limits ──────────────────────────────────────────────────────────────────────────────────

function fitsState(value: object): boolean {
  return utf8ByteLength(JSON.stringify(value)) <= MAX_STATE_UTF8_BYTES;
}

function utf8ByteLength(str: string): number {
  return utf8Encoder.encode(str).length;
}

/** Event JSON within the size limit, shortening `response` (escapes and non-English count extra). */
export function fitEventJson(event: Record<string, unknown>): string {
  const json = JSON.stringify(event);
  if (utf8ByteLength(json) <= MAX_EVENT_UTF8_BYTES || typeof event.response !== "string") {
    return json;
  }
  const suffix = "\n[truncated]";
  const text = event.response;
  const build = (chars: number) =>
    JSON.stringify({ ...event, response: `${text.slice(0, chars)}${suffix}` });
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (utf8ByteLength(build(mid)) <= MAX_EVENT_UTF8_BYTES) low = mid;
    else high = mid - 1;
  }
  return build(low);
}

// ── Speech recognition ───────────────────────────────────────────────────────────────────────────

/** Project names, so speech recognition spells them right ("t3code", not "tea three code"). */
export function buildRecognitionTerms(): string[] {
  const terms = new Set(["T3 Code", "Omnio", "Claude", "Codex", "worktree"]);
  let size = 0;
  for (const project of listLiveProjects()) {
    const title = project.title.trim();
    if (!title || title.length > 60 || terms.has(title)) continue;
    size += title.length + 1;
    if (size > MAX_RECOGNITION_CHARS) break;
    terms.add(title);
  }
  return [...terms];
}
