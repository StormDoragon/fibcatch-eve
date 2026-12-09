import { defineTool } from "eve/tools";
import { z } from "zod";
import { checkRun, runSchema } from "../lib/fibcatch.ts";

export default defineTool({
  description:
    "Check another AI agent's or n8n workflow's run. Compares the final answer with what each tool actually returned. " +
    "Flags numbers and claims no tool returned, tool errors the answer hid, wrong arithmetic, and the same action sent twice. " +
    "Returns a verdict (PASS, WARN, FAIL) and the cause: 'tool failure' (the tool or API broke) or 'answer failure' (the tools worked, the answer is wrong).",
  inputSchema: runSchema.extend({
    now: z
      .string()
      .optional()
      .describe("ISO time to judge freshness against. Leave out to use the current time."),
  }),
  async execute({ now, ...run }) {
    return checkRun(run, { now });
  },
});
