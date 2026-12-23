/** Marks a chat message that was sent by voice. */
const PREFIX = "[Voice] ";
const DETAILS_SEPARATOR = "\n\n";

/** What the user said comes first; the voice model's own wording and exact terms go below it. */
export function formatVoiceMessage(input: {
  readonly userTranscript: string | null;
  readonly instruction: string;
  readonly verbatimWords: string;
}): string {
  const { instruction, verbatimWords } = input;
  const lead = input.userTranscript?.trim() || instruction;
  const details: string[] = [];
  if (instruction.toLowerCase() !== lead.toLowerCase()) details.push(instruction);
  if (verbatimWords && !lead.includes(verbatimWords) && !instruction.includes(verbatimWords)) {
    details.push(`Exact terms: ${verbatimWords}`);
  }
  return [`${PREFIX}${lead}`, details.join("\n")].filter(Boolean).join(DETAILS_SEPARATOR);
}

export function isVoiceMessage(text: string): boolean {
  return text.startsWith(PREFIX);
}

export function parseVoiceMessage(text: string): {
  readonly transcript: string;
  readonly details: string | null;
} {
  const [transcript = "", ...details] = text.slice(PREFIX.length).split(DETAILS_SEPARATOR);
  return { transcript: transcript.trim(), details: details.join(DETAILS_SEPARATOR).trim() || null };
}
