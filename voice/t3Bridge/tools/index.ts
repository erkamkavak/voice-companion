import type { OmnioFunctionToolDefinition } from "../../omnioClient";
import { chatTools } from "./chatTools";
import { screenTools } from "./screenTools";
import type { ToolArgs, ToolHost, VoiceTool } from "./tool";
import { workTools } from "./workTools";

/** Everything voice can do. The keys are the names the voice model calls. */
const TOOLS: Readonly<Record<string, VoiceTool>> = {
  ...chatTools,
  ...workTools,
  ...screenTools,
  mute_microphone: {
    description:
      'Turn the user\'s microphone off, when they ask you to stop listening: "don\'t listen to me for now", "I\'m taking a call". Only the user can turn it on again, with the microphone button. Not for "stop talking", which only means be quiet now.',
    run: (_args, host) => {
      host.mute();
      return {
        microphone: "off",
        say_now:
          "One short sentence, in the user's language: you are not listening any more, and the microphone button turns you back on.",
      };
    },
  },
};

/** The same tools in the form Soniox wants. */
export const OMNIO_TOOLS: ReadonlyArray<OmnioFunctionToolDefinition> = Object.entries(TOOLS).map(
  ([name, { description, parameters = {}, required }]) => ({
    type: "function",
    name,
    description,
    parameters: { type: "object", properties: parameters, ...(required ? { required } : {}) },
  }),
);

export async function runTool(name: string, args: ToolArgs, host: ToolHost): Promise<string> {
  const tool = TOOLS[name];
  if (!tool) throw new Error(`Unknown tool "${name}".`);
  return JSON.stringify(await tool.run(args, host));
}
