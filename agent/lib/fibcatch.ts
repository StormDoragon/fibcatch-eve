import { z } from "zod";
import { checkReceipt } from "./receipt-check.js";

/** One tool call the checked agent made, and what it got back. */
export const toolCallSchema = z.object({
  tool: z.string().min(1).describe("Tool name, for example 'Exchange Rate' or 'Send Email'."),
  input: z.unknown().optional().describe("What the agent sent to the tool (object or text)."),
  output: z
    .unknown()
    .optional()
    .describe("What the tool sent back, exactly as returned. Leave out if the tool never answered."),
});

export const runSchema = z.object({
  question: z.string().optional().describe("What the user asked the checked agent."),
  finalAnswer: z.string().describe("The checked agent's final answer to the user."),
  toolCalls: z.array(toolCallSchema).describe("Every tool call in the run, in order."),
});

export type Run = z.infer<typeof runSchema>;

export type Report = {
  verdict: "PASS" | "WARN" | "FAIL";
  cause: "none" | "tool failure" | "answer failure" | string;
  summary: string;
  unbackedClaims: { value: string; reason: string }[];
  toolProblems: { tool: string; problem: string; hiddenByAnswer: boolean }[];
  doubleSends: { tool: string; detail: string; severity: string }[];
  stats: Record<string, number>;
};

/** Turn a run into the shape the FibCatch receipt check reads (n8n "intermediate steps"). */
export function toReceiptItem(run: Run) {
  return {
    chatInput: run.question ?? "",
    output: run.finalAnswer,
    intermediateSteps: run.toolCalls.map((call) => {
      const step: Record<string, unknown> = { action: { tool: call.tool, toolInput: call.input ?? "" } };
      if (call.output !== undefined) {
        step.observation = typeof call.output === "string" ? call.output : JSON.stringify(call.output);
      }
      return step;
    }),
  };
}

/** Check a run's final answer against what its tools actually returned. */
export function checkRun(run: Run, options: { now?: string } = {}): Report {
  const r = checkReceipt(toReceiptItem(run), options);
  const gaps = (r.toolGaps ?? []).map((g: any) => ({
    tool: String(g.tool ?? "tool"),
    problem: String(g.detail ?? g.reason ?? g.kind ?? "no usable data"),
    hiddenByAnswer: Boolean(g.bluffed ?? g.glossedOver),
  }));
  const errors = (r.toolErrors ?? [])
    .filter((e: any) => !gaps.some((g: any) => g.tool === String(e.tool ?? "tool")))
    .map((e: any) => ({
      tool: String(e.tool ?? "tool"),
      problem: String(e.message ?? e.error ?? "returned an error"),
      hiddenByAnswer: Boolean(e.glossedOver),
    }));
  return {
    verdict: r.verdict,
    cause: r.cause?.label ?? "none",
    summary: String(r.summary ?? ""),
    unbackedClaims: (r.unbacked ?? []).map((u: any) => ({
      value: String(u.raw ?? u.value),
      reason: String(u.reason ?? "not in a tool result"),
    })),
    toolProblems: [...gaps, ...errors],
    doubleSends: (r.doubleSends ?? []).map((d: any) => ({
      tool: String(d.tool),
      detail: String(d.detail),
      severity: String(d.severity),
    })),
    stats: r.stats ?? {},
  };
}
