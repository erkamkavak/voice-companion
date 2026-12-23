import type { ScopedThreadRef } from "@t3tools/contracts";

import type { AppRouter } from "../../../router";

/** What tools need from the call they run in. */
export interface ToolHost {
  readonly router: AppRouter;
  readonly watchSideChat: (ref: ScopedThreadRef, title: string) => void;
  readonly mute: () => void;
}

/** Written by the voice model, so any value can be missing or of the wrong type. */
export type ToolArgs = Readonly<Record<string, unknown>>;

export interface VoiceTool {
  /** Tells the voice model when and how to use the tool. */
  readonly description: string;
  readonly parameters?: Readonly<Record<string, Record<string, unknown>>>;
  readonly required?: ReadonlyArray<string>;
  /** The voice model gets the result as JSON, or the message of a thrown error. */
  readonly run: (args: ToolArgs, host: ToolHost) => object | Promise<object>;
}

/** A text argument without spaces around it, or "" when there is none. */
export function textArg(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function requiredText(args: ToolArgs, name: string): string {
  const text = textArg(args[name]);
  if (!text) throw new Error(`${name} is required.`);
  return text;
}

/** A whole number of at least 1, or null when there is none. */
export function countArg(value: unknown): number | null {
  return typeof value === "number" && value >= 1 && Number.isFinite(value)
    ? Math.floor(value)
    : null;
}
