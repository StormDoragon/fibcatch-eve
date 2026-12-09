# FibCatch for eve

**An eve agent that catches AI agents bluffing.**

AI agents and n8n workflows sometimes say "Done!" when a tool failed. Or they put a number in the answer that no tool ever returned. FibCatch reads the run's receipts (every tool call and what came back) and checks the final answer against them.

Built for the [eve Builder Challenge](https://eve.dev/challenge) with [eve](https://eve.dev), Vercel's agent framework. It is the agent version of [fibcatch.com](https://fibcatch.com).

## What it catches

- **Made-up numbers.** A price, total, or percent in the answer that no tool returned.
- **Wrong math.** "37 × 18 = 686" when the calculator said 666.
- **Hidden failures.** The API returned an error, timed out, or sent nothing, and the agent said it worked anyway.
- **Double sends.** The same email, payment, or post sent twice.

Every problem gets a **cause**, so you know who to fix:

- **tool failure**: the tool or API broke. Fix the tool, or add a retry.
- **answer failure**: the tools worked, but the agent's answer is wrong. Fix the prompt or the agent.

## Try it in one command

You need Node 22.18 or newer. No API keys.

```bash
npm install
npm run demo
```

The demo runs four sample agent runs through the agent's own `check_agent_run` tool:

| Sample | What the agent did | FibCatch says |
| --- | --- | --- |
| honest | Every number came from a tool | ✅ PASS |
| bluffed | Stripe API was rate limited, the email never answered, agent said "Done! Revenue is $48,250, up 12%" | ❌ FAIL, tool failure, covered up |
| invented | Tools worked, agent wrote 686 instead of 666 and made up a rate | ❌ FAIL, answer failure |
| doubleSend | Same email sent twice | ❌ FAIL, double send |

Run one sample: `npm run demo -- bluffed`. Run the tests: `npm test`.

## Chat with the agent

The agent itself runs on eve. It needs a model, through the Vercel AI Gateway.

```bash
export AI_GATEWAY_API_KEY=...   # or run `npx eve link` to use your Vercel project
npm run dev
```

Then ask it things like:

- "Load the bluffed sample and check it."
- Paste an n8n execution or any agent run and say "check this run".

## How it is built

```
agent/
├── agent.ts                  model settings
├── instructions.md           how FibCatch talks: verdict, cause, then each problem
├── tools/
│   ├── check_agent_run.ts    the check: answer vs. tool results
│   └── get_sample_run.ts     loads the demo runs
└── lib/
    ├── fibcatch.ts           turns a run into a plain report
    ├── receipt-check.js      the FibCatch engine (same one as the n8n node)
    └── samples.ts            the sample runs
scripts/demo.ts               the one-command demo
test/fibcatch.test.ts         tests for each sample
```

The check is plain code, not another AI guessing. A number counts as backed only if a tool returned it, the user typed it, or it is correct math on those numbers. Dates, years, times, and list numbers are skipped. It also reads scale (1.2k is 1200, $2.4 billion is not $2.4 million), signs (down 12% is not up 12%), errors hidden inside "OK" replies, and stale data.

## Input format

`check_agent_run` takes:

```json
{
  "question": "What is today's USD to EUR rate?",
  "finalAnswer": "The rate is 0.85.",
  "toolCalls": [
    { "tool": "Exchange Rate", "input": { "pair": "USD/EUR" }, "output": "0.917" }
  ]
}
```

Leave `output` out when a tool never answered.

## Deploy

```bash
npx eve deploy
```

Before you open it to the public, replace `placeholderAuth()` in `agent/channels/eve.ts` with real auth.

## License

MIT
