import { defineTool } from "eve/tools";
import { z } from "zod";
import { samples } from "../lib/samples.ts";

const names = Object.keys(samples) as [string, ...string[]];

export default defineTool({
  description:
    "Load a built-in sample agent run so you can show how FibCatch works. " +
    "'honest' is a clean run, 'bluffed' hides a failed API call behind a success message, " +
    "'invented' makes up numbers, 'doubleSend' sends the same email twice.",
  inputSchema: z.object({ name: z.enum(names) }),
  async execute({ name }) {
    const sample = samples[name];
    return { name, title: sample.title, run: sample.run };
  },
});
