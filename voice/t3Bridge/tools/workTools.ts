import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { CommandId, type RuntimeMode, type ScopedThreadRef } from "@t3tools/contracts";

import { useComposerDraftStore } from "../../../composerDraftStore";
import { newMessageId, newThreadId, randomUUID } from "../../../lib/utils";
import { appAtomRegistry } from "../../../rpc/atomRegistry";
import { threadEnvironment } from "../../../state/threads";
import { formatVoiceMessage } from "../../voiceMessage";
import { useVoiceStore, type ActiveChatActions, type BoundChat } from "../../voiceStore";
import {
  findProject,
  findThread,
  findThreadById,
  isSideChat,
  listLiveProjects,
  listProjectThreads,
  listThreadsByRecency,
  openChat,
  refOf,
  requireCurrentThread,
  type VisibleThread,
} from "../chats";
import { requiredText, textArg, type ToolArgs, type VoiceTool } from "./tool";

/**
 * Do not lose what the user said to a dropped connection. T3 Code 0.1.17 needs the option; later
 * versions do it by default and dropped the option from the type, which a spread allows.
 */
const RESEND_UNTIL_ANSWERED = { resendUntilAnswered: true };

const VERBATIM_WORDS = {
  type: "string",
  description:
    "Optional exact symbol names, file paths, error strings, flags, or URLs spoken by the user that must not be paraphrased.",
};

/** Starting, steering and stopping the coding agents. */
export const workTools: Readonly<Record<string, VoiceTool>> = {
  send_to_thread: {
    description:
      "Dispatch or steer work in bound_chat, which may not be the chat on screen. Always goes to bound_chat; to work in another thread, call switch_context first. Returns immediately while work runs in the background.",
    parameters: {
      prompt: { type: "string", description: "Clear instruction or steering message." },
      verbatim_words: VERBATIM_WORDS,
    },
    required: ["prompt"],
    run: async (args) => {
      const text = messageFromUser(args);
      const { boundChat, activeChat, activeChatActions } = useVoiceStore.getState();
      const threadId = boundChat?.threadId ?? activeChat?.threadId;
      if (!threadId) {
        throw new Error(
          "Not bound to a chat and no chat is open. Call switch_context with a thread first.",
        );
      }
      const thread = findThreadById(threadId);
      const composer = activeChat?.threadId === threadId ? activeChatActions : null;
      const sent = {
        status: "dispatched_running",
        mode: "steer",
        thread_id: threadId,
        title: thread?.title ?? activeChat?.threadTitle ?? boundChat?.title ?? "Active chat",
        note: "Work has only started in the background—do NOT claim it is done yet. Wait for thread_response.",
      };

      // Only an unsent draft goes through the composer, which creates the chat on the server. For
      // any other chat the composer would clear what the user is typing, attach files waiting in
      // it, and answer an open question or decline an approval with the voice message.
      if (!thread) {
        if (composer) {
          await sendDraft(composer, threadId, text);
          return sent;
        }
        throw new Error(
          boundChat?.isDraft
            ? "The bound chat is an unsent draft that is not on screen. Open it, or call switch_context."
            : "The bound chat could not be found. Call switch_context with a thread.",
        );
      }

      const runtimeMode = chosenRuntimeMode(thread);
      if (runtimeMode !== thread.runtimeMode) await setRuntimeMode(refOf(thread), runtimeMode);
      const modelSelection = composer?.getModelSelection() ?? thread.modelSelection;
      const result = await runAtomCommand(appAtomRegistry, threadEnvironment.startTurn, {
        environmentId: thread.environmentId,
        input: {
          threadId: thread.id,
          message: newUserMessage(text),
          ...(modelSelection === undefined ? {} : { modelSelection }),
          runtimeMode,
          interactionMode: thread.interactionMode ?? "default",
          dispatchMode: "steer",
          createdAt: new Date().toISOString(),
          ...RESEND_UNTIL_ANSWERED,
        },
      });
      if (result._tag === "Failure") throw new Error("Failed to dispatch message to thread.");
      return sent;
    },
  },

  new_chat: {
    description:
      "Start a NEW coding chat in a project (by project name) with a first message, and make it bound_chat. Use when the user asks to start fresh work in a project rather than continue an existing chat. Works from Main mode. Returns immediately while work runs in the background.",
    parameters: {
      project: { type: "string", description: "Project name (or part of it)." },
      prompt: { type: "string", description: "The first message for the new chat." },
      verbatim_words: VERBATIM_WORDS,
      title: { type: "string", description: "Optional short chat title." },
      focus_ui: { type: "boolean", description: "Open the new chat on screen (default true)." },
    },
    required: ["project", "prompt"],
    run: async (args, { router, moveVoice }) => {
      const projectName = requiredText(args, "project");
      const text = messageFromUser(args);
      const project = findProject(projectName);
      if (!project) {
        const names = listLiveProjects().map((p) => p.title);
        throw new Error(
          `No project matches "${projectName}". Projects: ${names.slice(0, 15).join(", ") || "none"}.`,
        );
      }
      // Reuse the model and modes of the project's most recent chat, else of the latest chat.
      const template =
        listProjectThreads(project)[0] ??
        listThreadsByRecency().find((t) => t.environmentId === project.environmentId);
      if (!template) {
        throw new Error(
          "No earlier chat to copy a model from. Start the first chat in T3 Code by hand.",
        );
      }

      const threadId = newThreadId();
      const title = (textArg(args.title) || requiredText(args, "prompt")).slice(0, 60);
      const createdAt = new Date().toISOString();
      const settings = {
        modelSelection: template.modelSelection,
        runtimeMode: chosenRuntimeMode(template),
        interactionMode: "default",
      } as const;
      const result = await runAtomCommand(appAtomRegistry, threadEnvironment.startTurn, {
        environmentId: project.environmentId,
        input: {
          threadId,
          message: newUserMessage(text),
          titleSeed: title,
          ...settings,
          bootstrap: {
            createThread: {
              projectId: project.id,
              title,
              ...settings,
              branch: null,
              worktreePath: null,
              createdAt,
            },
          },
          createdAt,
          ...RESEND_UNTIL_ANSWERED,
        },
      });
      if (result._tag === "Failure") {
        throw new Error(`Could not start a new chat in ${project.title}.`);
      }

      const chat: BoundChat = {
        threadRef: scopeThreadRef(project.environmentId, threadId),
        threadId: String(threadId),
        title,
        projectTitle: project.title,
        isDraft: false,
      };
      moveVoice(chat, `New chat in ${project.title}: ${title}`);
      const focusUi = args.focus_ui !== false;
      if (focusUi) await openChat(router, chat);
      return {
        status: "dispatched_running",
        thread_id: threadId,
        title,
        project: project.title,
        focused_ui: focusUi,
        note: "The new chat is bound_chat and its work has only started. Do NOT claim it is done; wait for thread_response.",
      };
    },
  },

  launch_side_thread: {
    description:
      "Start a parallel side thread on the bound (or viewed) workspace for a one-off lookup or background check without interrupting the main thread.",
    parameters: {
      prompt: { type: "string", description: "Self-contained question or lookup task." },
      verbatim_words: VERBATIM_WORDS,
      title: { type: "string", description: "Optional short title for the side thread." },
    },
    required: ["prompt"],
    run: async (args, host) => {
      const text = withVerbatimWords(requiredText(args, "prompt"), textArg(args.verbatim_words));
      const title = textArg(args.title).slice(0, 60) || "Side lookup";
      const current = requireCurrentThread(host.router);
      // The server refuses a side chat of a side chat, so start it from the parent.
      const parentId = isSideChat(current) ? current.lineage.parentThreadId : null;
      const source = parentId ? findThreadById(String(parentId)) : current;
      if (!source) throw new Error("The parent of this side chat cannot be reached.");

      const { environmentId } = source;
      const sideThreadId = newThreadId();
      const fork = await runAtomCommand(appAtomRegistry, threadEnvironment.forkSideChat, {
        environmentId,
        input: {
          commandId: CommandId.make(randomUUID()),
          sourceThreadId: source.id,
          targetThreadId: sideThreadId,
          title,
        },
      });
      if (fork._tag === "Failure") throw new Error("Could not fork a side thread.");
      const sideRef = scopeThreadRef(environmentId, sideThreadId);

      // The new side chat has the access mode its parent had on the server.
      const runtimeMode = chosenRuntimeMode(current);
      if (runtimeMode !== source.runtimeMode) await setRuntimeMode(sideRef, runtimeMode);
      const turn = await runAtomCommand(appAtomRegistry, threadEnvironment.startTurn, {
        environmentId,
        input: {
          threadId: sideThreadId,
          message: newUserMessage(text),
          ...(source.modelSelection === undefined ? {} : { modelSelection: source.modelSelection }),
          titleSeed: title,
          runtimeMode,
          interactionMode: "default",
          createdAt: new Date().toISOString(),
          ...RESEND_UNTIL_ANSWERED,
        },
      });
      if (turn._tag === "Failure") {
        throw new Error("Side thread forked, but starting its turn failed.");
      }

      host.watchSideChat(sideRef, title);
      host.addAction(`Side lookup: ${title}`);
      return {
        status: "dispatched_running",
        side_thread_id: sideThreadId,
        title,
        note: "Side lookup is running in parallel without interrupting the main thread. Wait for side_thread_response.",
      };
    },
  },

  stop_thread: {
    description: "Interrupt/stop the currently running turn on the bound (or specified) thread.",
    parameters: {
      thread_id: {
        type: "string",
        description: "Optional thread ID. Omit to stop bound_chat (or viewed thread).",
      },
    },
    run: async (args, { router, addAction }) => {
      const query = textArg(args.thread_id);
      const thread = query ? findThread(query) : requireCurrentThread(router);
      if (!thread) throw new Error(`No chat matches "${query}".`);
      const result = await runAtomCommand(appAtomRegistry, threadEnvironment.interruptTurn, {
        environmentId: thread.environmentId,
        input: { threadId: refOf(thread).threadId, createdAt: new Date().toISOString() },
      });
      if (result._tag === "Failure") throw new Error("Failed to interrupt thread turn.");
      addAction(`Stopped ${thread.title}`);
      return { stopped: true, thread_id: thread.id };
    },
  },
};

/**
 * The access mode the user picked for a chat, such as Supervised. T3 Code keeps a new pick in the
 * chat's composer, and saves it on the server only when a message is sent from there.
 */
function chosenRuntimeMode(thread: VisibleThread): RuntimeMode {
  const composer = useComposerDraftStore.getState().getComposerDraft(refOf(thread));
  return composer?.runtimeMode ?? thread.runtimeMode;
}

/** A message to an existing chat runs in the mode saved on the server, so save it first. */
async function setRuntimeMode(ref: ScopedThreadRef, runtimeMode: RuntimeMode): Promise<void> {
  const result = await runAtomCommand(appAtomRegistry, threadEnvironment.setRuntimeMode, {
    environmentId: ref.environmentId,
    input: { threadId: ref.threadId, runtimeMode, createdAt: new Date().toISOString() },
  });
  if (result._tag === "Failure") {
    throw new Error("Could not apply the chat's access mode, so the message was not sent.");
  }
}

/** The composer shows its own errors and tells the caller nothing, so check what it did. */
async function sendDraft(
  composer: ActiveChatActions,
  threadId: string,
  text: string,
): Promise<void> {
  const readDrafts = () => useComposerDraftStore.getState().draftThreadsByThreadKey;
  const key = Object.entries(readDrafts()).find(([, draft]) => draft.threadId === threadId)?.[0];
  await composer.sendDraft(text);
  // A sent draft is marked with the chat it became, and removed once that chat is open.
  const draft = key === undefined ? undefined : readDrafts()[key];
  if (draft && !draft.promotedTo) {
    throw new Error(
      "T3 Code did not send the message, and the chat on screen shows why. No work has started. Tell the user, and do not send it again by yourself.",
    );
  }
}

function newUserMessage(text: string) {
  return { messageId: newMessageId(), role: "user", text, attachments: [] } as const;
}

/** The user's own words, with what Omnio made of them added below. */
function messageFromUser(args: ToolArgs): string {
  return formatVoiceMessage({
    userTranscript: useVoiceStore.getState().lastUserTranscript,
    instruction: requiredText(args, "prompt"),
    verbatimWords: textArg(args.verbatim_words),
  });
}

function withVerbatimWords(prompt: string, verbatimWords: string): string {
  if (!verbatimWords || prompt.includes(verbatimWords)) return prompt;
  return `${prompt}\n\nExact terms from user: ${verbatimWords}`;
}
