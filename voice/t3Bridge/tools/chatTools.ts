import {
  resolveBackgroundThreadRequest,
  resolveBackgroundThreadRunStatus,
} from "../../../components/backgroundThreadAnnouncement";
import { selectThreadRightPanelState, useRightPanelStore } from "../../../rightPanelStore";
import { activeThreadId, useVoiceStore } from "../../voiceStore";
import {
  findCurrentThread,
  findProject,
  findThread,
  findThreadById,
  formatActivityLabel,
  getActiveBoundChat,
  getCurrentActiveChat,
  getLastAnswer,
  getRecentMessages,
  isSideChat,
  isToday,
  listLiveProjects,
  listProjectThreads,
  listThreadsByRecency,
  localDayKey,
  MAX_ANSWER_CHARS,
  openThread,
  projectOf,
  refOf,
  sideChatParentTitle,
  threadActivityMs,
  threadAttention,
  threadRowStatus,
  toBoundChat,
  truncate,
  waitForMessages,
  workspaceFolderOf,
  type VisibleThread,
} from "../chats";
import { describeBoundChat } from "../state";
import { countArg, requiredText, textArg, type VoiceTool } from "./tool";

/** Long enough for messages to load, so the result can include them. */
const SWITCH_WAIT_MS = 1_500;

/** Finding, reading and moving between chats. */
export const chatTools: Readonly<Record<string, VoiceTool>> = {
  switch_context: {
    description:
      'Rebind voice context to a different chat or side chat (thread_id or partial title; the most recently active match wins), a project name (opens that project\'s most recent chat), "current" for the chat on screen, or "main" for unbound Main mode overseeing all chats. By default also opens the chat on screen (a side chat opens as a tab beside its parent). Voice stays on bound_chat when the user opens another chat by hand; it moves only through this tool or the user\'s "Move here" button.',
    parameters: {
      target: {
        type: "string",
        description:
          'Thread ID, partial chat title, project name, "current" (chat on screen), or "main" (unbound).',
      },
      focus_ui: {
        type: "boolean",
        description:
          "Open the target thread on screen (default true). Pass false only to work in a thread in the background without moving the user's screen.",
      },
    },
    required: ["target"],
    run: async (args, { router, moveVoice }) => {
      const target = requiredText(args, "target");
      const keyword = target.toLowerCase();

      if (["main", "unbound", "none"].includes(keyword)) {
        moveVoice(null);
        return { mode: "main", bound_chat: null };
      }

      if (["current", "viewed"].includes(keyword)) {
        const chat = getActiveBoundChat();
        if (!chat) throw new Error("No chat is currently open on screen.");
        if (chat.threadRef) await waitForMessages(chat.threadRef, SWITCH_WAIT_MS);
        moveVoice(chat);
        return { mode: "chat_bound", bound_chat: describeBoundChat() };
      }

      const thread = findThread(target) ?? findLatestChatOfProject(target);
      if (!thread) {
        throw new Error(
          `No chat or project matches "${target}". Call list_threads or list_projects.`,
        );
      }
      const focusUi = args.focus_ui !== false;
      await waitForMessages(refOf(thread), SWITCH_WAIT_MS);
      moveVoice(toBoundChat(thread));
      if (focusUi) await openThread(router, thread);
      return { mode: "chat_bound", focused_ui: focusUi, bound_chat: describeBoundChat() };
    },
  },

  focus_thread: {
    description:
      "Show a chat (thread_id or partial title) on the user's screen. Voice does NOT move with it: bound_chat stays the same and send_to_thread still goes there. To open a chat and work in it, use switch_context.",
    parameters: {
      thread_id: { type: "string", description: "The thread ID or title to open." },
    },
    required: ["thread_id"],
    run: async (args, { router, addAction }) => {
      const thread = requireThread(textArg(args.thread_id));
      await openThread(router, thread);
      addAction(`Focused ${thread.title}`);
      const { boundChat } = useVoiceStore.getState();
      return {
        focused: true,
        thread_id: thread.id,
        title: thread.title,
        bound_chat: boundChat?.title ?? null,
        is_bound_chat: boundChat?.threadId === String(thread.id),
      };
    },
  },

  get_session_context: {
    description:
      "Fetch deeper context for the bound session, currently viewed session, or any thread_id: full metadata, workspace path, branch, open right-panel tabs, pending approvals, and up to 20 recent user/assistant messages.",
    parameters: {
      thread_id: {
        type: "string",
        description:
          'Optional thread ID, partial title, or "viewed" for the currently viewed chat. Omit to inspect bound_chat (or viewed chat in Main Mode).',
      },
      max_messages: {
        type: "integer",
        description: "How many recent messages to return (default 10, max 20).",
      },
    },
    run: async (args, { router }) => {
      const query = textArg(args.thread_id);
      const maxMessages = Math.min(20, countArg(args.max_messages) ?? 10);
      const wantsViewed = ["viewed", "current"].includes(query.toLowerCase());
      const activeChat =
        query === "" ? getCurrentActiveChat() : useVoiceStore.getState().activeChat;

      let thread = findCurrentThread(router);
      if (wantsViewed) thread = findThreadById(activeChat?.threadId ?? "");
      else if (query) thread = findThread(query);
      if (!thread) {
        // A draft is not on the server yet, but it can be on screen.
        if (activeChat && (!query || wantsViewed || activeChat.threadId === query)) {
          return {
            thread_id: activeChat.threadId,
            title: activeChat.threadTitle ?? "New chat (draft)",
            is_draft: activeChat.isDraft,
            project: activeChat.projectTitle,
            workspace_path: activeChat.projectCwd,
            branch: activeChat.branch,
            provider: activeChat.provider,
            model: activeChat.model,
            status: activeChat.phase,
            recent_messages: activeChat.recentMessages,
          };
        }
        throw new Error("No matching or active session found.");
      }

      const ref = refOf(thread);
      await waitForMessages(ref, 2_000);
      const { surfaces } = selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        ref,
      );
      return {
        thread_id: thread.id,
        title: thread.title,
        project: projectOf(thread)?.title ?? null,
        workspace_path: workspaceFolderOf(thread),
        branch: thread.branch ?? null,
        provider: thread.modelSelection?.instanceId ?? null,
        model: thread.modelSelection?.model ?? null,
        status: resolveBackgroundThreadRunStatus(thread),
        pending_request: resolveBackgroundThreadRequest(thread).request,
        open_right_panel_tabs: surfaces.map((s) =>
          s.kind === "file"
            ? { kind: "file", relativePath: s.relativePath, revealLine: s.revealLine }
            : { kind: s.kind, id: s.id },
        ),
        recent_messages: getRecentMessages(ref, maxMessages, 900),
      };
    },
  },

  read_thread: {
    description:
      "Read another thread's status and last assistant response on demand without switching bound_chat or the user's screen.",
    parameters: {
      thread_id: {
        type: "string",
        description: "Thread ID (or partial thread title) to inspect.",
      },
    },
    required: ["thread_id"],
    run: async (args) => {
      const thread = requireThread(textArg(args.thread_id));
      await waitForMessages(refOf(thread));
      const answer = getLastAnswer(refOf(thread));
      return {
        thread_id: thread.id,
        title: thread.title,
        provider: thread.modelSelection?.instanceId ?? null,
        status: resolveBackgroundThreadRunStatus(thread),
        needs: threadAttention(thread),
        last_active: formatActivityLabel(threadActivityMs(thread)),
        last_response: answer && truncate(answer.text, MAX_ANSWER_CHARS),
      };
    },
  },

  list_threads: {
    description:
      'List chats across all projects, most recently active first, with last activity time, status, and what each needs from the user ("needs": approval, input, action, failed, plan_ready, unread_result). Side chats are included and carry "side_of" (their parent chat). Use filter "today" for chats active today, "waiting" for chats that need the user, "unread" for finished results not opened yet, "side_chats" for side chats only (add parent to list one chat\'s side chats).',
    parameters: {
      filter: {
        type: "string",
        enum: ["recent", "today", "waiting", "unread", "running", "side_chats"],
        description: 'Which chats to list (default "recent").',
      },
      project: {
        type: "string",
        description: "Optional project name to list only that project's chats.",
      },
      parent: {
        type: "string",
        description:
          "Optional chat id or title: list only the side chats of that chat (implies side chats).",
      },
      limit: { type: "integer", description: "Max chats to return (default 20, max 50)." },
    },
    run: (args) => {
      const limit = Math.min(50, countArg(args.limit) ?? 20);
      const filter = textArg(args.filter) || "recent";
      const projectQuery = textArg(args.project);
      const project = projectQuery ? findProject(projectQuery) : null;
      if (projectQuery && !project) {
        throw new Error(`No project matches "${projectQuery}". Call list_projects.`);
      }
      const parentQuery = textArg(args.parent);
      const parent = parentQuery ? findThread(parentQuery) : null;
      if (parentQuery && !parent) {
        throw new Error(`No chat matches "${parentQuery}". Call list_threads first.`);
      }

      const threads = (project ? listProjectThreads(project) : listThreadsByRecency())
        .filter((t) => !parent || isSideChatOf(t, parent))
        .filter((t) => matchesFilter(t, filter));
      const state = useVoiceStore.getState();
      return {
        filter,
        project: project?.title ?? null,
        ...(parent ? { parent: parent.title } : {}),
        today: localDayKey(Date.now()),
        total_matching: threads.length,
        threads: threads.slice(0, limit).map((t) => {
          const activeMs = threadActivityMs(t);
          return {
            thread_id: t.id,
            title: t.title,
            project: projectOf(t)?.title ?? null,
            ...(isSideChat(t) ? { side_of: sideChatParentTitle(t) } : {}),
            last_active: formatActivityLabel(activeMs),
            last_active_at: activeMs > 0 ? new Date(activeMs).toISOString() : null,
            status: threadRowStatus(t),
            needs: threadAttention(t),
            settled: t.settledOverride === "settled" || t.settledAt !== null,
            pinned: t.pinnedAt !== null,
            provider: t.modelSelection?.instanceId ?? null,
            model: t.modelSelection?.model ?? null,
            is_bound: String(t.id) === state.boundChat?.threadId,
            is_viewed: String(t.id) === activeThreadId(state),
          };
        }),
      };
    },
  },

  list_projects: {
    description:
      "List the user's projects with their folder, number of chats, chats active today, chats waiting on the user, and last activity.",
    run: () => ({
      projects: listLiveProjects()
        .map((project) => {
          const threads = listProjectThreads(project);
          const latest = threads[0];
          return { project, threads, latest, activeMs: latest ? threadActivityMs(latest) : 0 };
        })
        .sort((a, b) => b.activeMs - a.activeMs)
        .map(({ project, threads, latest, activeMs }) => ({
          project: project.title,
          folder: project.workspaceRoot,
          chats: threads.length,
          chats_today: threads.filter((t) => isToday(threadActivityMs(t))).length,
          waiting: threads.filter((t) => threadAttention(t) !== null).length,
          last_active: formatActivityLabel(activeMs),
          latest_chat: latest?.title ?? null,
        })),
    }),
  },
};

function requireThread(query: string): VisibleThread {
  const thread = findThread(query);
  if (!thread) throw new Error(`Thread "${query}" not found.`);
  return thread;
}

function findLatestChatOfProject(name: string): VisibleThread | null {
  const project = findProject(name);
  if (!project) return null;
  const latest = listProjectThreads(project)[0];
  if (!latest) {
    throw new Error(
      `Project "${project.title}" has no chats yet. Use new_chat to start one there.`,
    );
  }
  return latest;
}

function isSideChatOf(thread: VisibleThread, parent: VisibleThread): boolean {
  return (
    isSideChat(thread) &&
    thread.environmentId === parent.environmentId &&
    thread.lineage.parentThreadId === parent.id
  );
}

function matchesFilter(thread: VisibleThread, filter: string): boolean {
  switch (filter) {
    case "today":
      return isToday(threadActivityMs(thread));
    case "waiting":
      return threadAttention(thread) !== null;
    case "unread":
      return threadAttention(thread) === "unread_result";
    case "running":
      return ["working", "preparing"].includes(threadRowStatus(thread) ?? "");
    case "side_chats":
      return isSideChat(thread);
    default:
      return true;
  }
}
