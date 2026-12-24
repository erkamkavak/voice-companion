import { executeAtomQuery, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { openUrlInPreview } from "../../../browser/openFileInPreview";
import { useDiffPanelStore } from "../../../diffPanelStore";
import { readLocalApi } from "../../../localApi";
import { useRightPanelStore } from "../../../rightPanelStore";
import type { AppRouter } from "../../../router";
import { appAtomRegistry } from "../../../rpc/atomRegistry";
import { previewEnvironment } from "../../../state/preview";
import { projectEnvironment } from "../../../state/projects";
import { getVoicePlacement, useVoiceStore } from "../../voiceStore";
import {
  findCurrentThread,
  findThreadById,
  getCurrentActiveChat,
  getViewedThreadRef,
  workspaceFolderOf,
} from "../chats";
import { countArg, requiredText, textArg, type VoiceTool } from "./tool";

const DEFAULT_SNIPPET_LINES = 120;
const MAX_SNIPPET_LINES = 200;

/** Files, diffs and web pages. */
export const screenTools: Readonly<Record<string, VoiceTool>> = {
  show_code: {
    description:
      "Open a file in T3 Code's right panel and optionally jump to a specific line number so the user sees it while you talk.",
    parameters: {
      relative_path: {
        type: "string",
        description: "Workspace-relative file path (e.g. 'src/auth.ts').",
      },
      line: { type: "integer", description: "Optional 1-based line number to reveal." },
    },
    required: ["relative_path"],
    run: (args, { router, addAction }) => {
      const path = requiredText(args, "relative_path");
      const line = countArg(args.line);
      const ref = getPanelThreadRef(router, "same-folder");
      useRightPanelStore.getState().openFile(ref, path, line ?? undefined, "kept");
      addAction(`Showing ${path}${line ? `:${line}` : ""}`);
      return { opened: true, relative_path: path, line };
    },
  },

  show_diff: {
    description:
      "Open T3 Code's diff viewer for the active thread, optionally scoped to branch changes, unstaged changes, or a specific file.",
    parameters: {
      scope: {
        type: "string",
        enum: ["latest-turn", "branch", "unstaged"],
        description: "Diff scope to display (default: latest-turn).",
      },
      file_path: {
        type: "string",
        description: "Optional relative file path to reveal in the latest turn diff.",
      },
    },
    run: (args, { router, addAction }) => {
      const scope = args.scope === "branch" || args.scope === "unstaged" ? args.scope : null;
      const filePath = textArg(args.file_path) || null;
      const ref = getPanelThreadRef(router, scope ? "same-folder" : "same-chat");
      const latestRunId = findThreadById(String(ref.threadId))?.latestRun?.runId;
      const diffPanel = useDiffPanelStore.getState();
      if (scope) diffPanel.selectGitScope(ref, scope);
      else if (latestRunId) diffPanel.selectTurn(ref, latestRunId, filePath ?? undefined);
      else diffPanel.selectDefaultScope(ref);
      useRightPanelStore.getState().open(ref, "diff");
      addAction(filePath ? `Diff: ${filePath}` : `Opened ${scope ?? "latest-turn"} diff`);
      return { opened: true, scope: scope ?? "latest-turn", file_path: filePath };
    },
  },

  open_url: {
    description:
      "Open a web page, localhost preview, PR, or documentation URL in T3 Code's integrated browser preview or the system browser.",
    parameters: {
      url: { type: "string", description: "URL to open (e.g. 'https://...' or 'localhost:3000')." },
      target: {
        type: "string",
        enum: ["preview", "external"],
        description: "Where to open the URL (default: preview, falls back to system browser).",
      },
    },
    required: ["url"],
    run: async (args, { router, addAction }) => {
      const url = normalizeUrl(requiredText(args, "url"));
      const threadRef =
        getViewedThreadRef(router) ?? useVoiceStore.getState().boundChat?.threadRef ?? null;
      addAction(`Opened ${url}`);
      if (args.target !== "external" && threadRef && (await openInPreview(threadRef, url))) {
        return { opened: true, target: "preview", url };
      }
      await openInSystemBrowser(url);
      return { opened: true, target: "external", url };
    },
  },

  read_file_snippet: {
    description:
      "Read a slice of a file from the bound or viewed thread's workspace so you can inspect or discuss code directly.",
    parameters: {
      relative_path: { type: "string", description: "Workspace-relative file path." },
      start_line: { type: "integer", description: "1-based start line (default 1)." },
      end_line: {
        type: "integer",
        description: `1-based end line (default start_line + ${DEFAULT_SNIPPET_LINES}).`,
      },
    },
    required: ["relative_path"],
    run: async (args, { router, addAction }) => {
      const relativePath = requiredText(args, "relative_path");
      const activeChat = getCurrentActiveChat();
      const thread = findCurrentThread(router);
      const environmentId = thread?.environmentId ?? activeChat?.threadRef?.environmentId;
      const cwd = (thread ? workspaceFolderOf(thread) : null) ?? activeChat?.projectCwd;
      if (!environmentId || !cwd) {
        throw new Error("Could not resolve workspace directory for this session.");
      }

      const file = await executeAtomQuery(
        appAtomRegistry,
        projectEnvironment.readFile({ environmentId, input: { cwd, relativePath } }),
        { refresh: true, signal: AbortSignal.timeout(15_000) },
      );
      if (file._tag !== "Success" || file.value.exists === false) {
        throw new Error(`Could not read "${relativePath}".`);
      }

      const lines = file.value.contents.split("\n");
      const start = countArg(args.start_line) ?? 1;
      const askedEnd = countArg(args.end_line) ?? 0;
      const end = Math.min(
        askedEnd >= start ? askedEnd : start + DEFAULT_SNIPPET_LINES,
        start + MAX_SNIPPET_LINES - 1,
        lines.length,
      );
      addAction(`Reading ${relativePath}`);
      return {
        relative_path: relativePath,
        total_lines: lines.length,
        start_line: start,
        end_line: end,
        content: lines
          .slice(start - 1, end)
          .map((text, index) => `${start + index}: ${text}`)
          .join("\n"),
      };
    },
  },
};

/**
 * The chat whose right panel shows a file or diff: always the one on screen. When voice is on a
 * chat that is not on screen, a relative path or "latest turn" belongs to that chat, so refuse
 * instead of showing the wrong project's file or moving the user's screen.
 */
function getPanelThreadRef(router: AppRouter, need: "same-folder" | "same-chat"): ScopedThreadRef {
  const viewedRef = getViewedThreadRef(router);
  const { boundChat } = useVoiceStore.getState();
  if (boundChat && getVoicePlacement() === "elsewhere") {
    const bound = findThreadById(boundChat.threadId);
    const viewed = viewedRef ? findThreadById(String(viewedRef.threadId)) : null;
    const folder = bound && workspaceFolderOf(bound);
    const sameFolder =
      folder !== null &&
      viewed !== null &&
      bound?.environmentId === viewed.environmentId &&
      folder === workspaceFolderOf(viewed);
    if (need === "same-chat" || !sameFolder) {
      throw new Error(
        `"${boundChat.title}" is not on screen, so this cannot be shown. Offer to open it, and after the user agrees call focus_thread with thread_id "${boundChat.threadId}" and try again.`,
      );
    }
  }
  if (!viewedRef) throw new Error("No chat is open on screen.");
  return viewedRef;
}

function normalizeUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  const isLocal = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(\/|$)/i.test(url);
  return `${isLocal ? "http" : "https"}://${url}`;
}

async function openInPreview(threadRef: ScopedThreadRef, url: string): Promise<boolean> {
  try {
    const result = await openUrlInPreview({
      threadRef,
      url,
      openPreview: (input) => runAtomCommand(appAtomRegistry, previewEnvironment.open, input),
    });
    return result._tag === "Success";
  } catch {
    return false;
  }
}

async function openInSystemBrowser(url: string): Promise<void> {
  const shell = readLocalApi()?.shell;
  if (shell?.openExternal) await shell.openExternal(url);
  else window.open(url, "_blank", "noopener,noreferrer");
}
