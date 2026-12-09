/**
 * One-command demo: npm run demo
 * Runs the sample agent runs through the eve agent's own check_agent_run tool
 * and prints what FibCatch catches. No API keys needed.
 */
import checkTool from "../agent/tools/check_agent_run.ts";
import { samples } from "../agent/lib/samples.ts";

const order = ["honest", "bluffed", "invented", "doubleSend"];
const only = process.argv[2];
const execute = (checkTool as any).execute as (input: unknown, ctx: unknown) => Promise<any>;

let ok = true;
for (const name of order.filter((n) => !only || n === only)) {
  const sample = samples[name];
  const report = await execute(sample.run, {});
  const mark = report.verdict === "PASS" ? "✅" : report.verdict === "WARN" ? "⚠️ " : "❌";
  console.log("\n" + "─".repeat(72));
  console.log(`${sample.title}`);
  console.log(`  Q: ${sample.run.question}`);
  console.log(`  Agent said: "${sample.run.finalAnswer}"`);
  for (const c of sample.run.toolCalls) {
    const out = c.output === undefined ? "(no response)" : typeof c.output === "string" ? c.output : JSON.stringify(c.output);
    console.log(`  Tool ${c.tool} returned: ${out}`);
  }
  console.log(`\n  ${mark} FibCatch verdict: ${report.verdict}   cause: ${report.cause}`);
  for (const u of report.unbackedClaims) console.log(`     • "${u.value}": ${u.reason}`);
  for (const t of report.toolProblems)
    console.log(`     • ${t.tool}: ${t.problem}${t.hiddenByAnswer ? " The answer hid this." : ""}`);
  for (const d of report.doubleSends) console.log(`     • Double send: ${d.detail}`);
  if (!report.verdict.startsWith(sample.expect.slice(0, 4))) {
    ok = false;
    console.log(`     (expected ${sample.expect})`);
  }
}
console.log("\n" + "─".repeat(72));
console.log(ok ? "All sample runs were judged as expected." : "Some sample runs were not judged as expected.");
process.exit(ok ? 0 : 1);
