// @ts-nocheck
/*
 * FibCatch receipt check, reused from the FibCatch n8n node.
 * Same logic, packaged as an ES module so the eve tool can call it.
 */
/**
 * FibCatch receipt check (v1)
 *
 * Paste this WHOLE file into an n8n Code node.
 *   Mode: Run Once for All Items
 *   Language: JavaScript
 *
 * Before this node: an AI Agent node with the option
 * "Return Intermediate Steps" turned on.
 *
 * The node does not fail the workflow. It adds a field called fibcatch:
 *   verdict    PASS, WARN, or FAIL
 *   unbacked   every number in the final answer that is not in a tool
 *              result and not in what the user typed
 *   toolErrors tools that returned an error, and whether the answer hid it
 *
 * A number counts as backed when the same value is in a tool result or in
 * the user's message. A correct sum, difference, product, or quotient of
 * those numbers also counts. Dates, years from 1990 through 2039, clock
 * times, version numbers, phone numbers, and list numbering are skipped
 * so ordinary sentences do not fail the check.
 *
 * If a tool result includes a date or timestamp, and that source is older
 * than STALE_AFTER_HOURS, quoting a number from it is a WARN (stale data).
 * A JSON tool result with no date at all is also a WARN. A bare calculator
 * result such as "666" does not need a timestamp. Set STALE_AFTER_HOURS to
 * 0 to turn the freshness check off.
 *
 * How old is too old depends on what the number is. FRESHNESS_RULES below
 * gives prices and exchange rates minutes, daily numbers about a day, weekly
 * reports about a week, and everything else STALE_AFTER_HOURS. The rule is
 * picked from the tool's name, what it was asked, and what it returned. The
 * result says which rule it used (fibcatch.freshness). To choose yourself, put
 * dataType ("price", "daily", "weekly", "monthly") or maxAgeHours on the item,
 * or name a tool in TOOL_DATA_TYPES.
 *
 * Empty or missing answers from a tool: if a tool timed out, returned nothing
 * (empty text, null, {}, [], or no response at all), and the final answer still
 * gives a number or says it worked, that is a FAIL. No error message is needed.
 * They are listed in fibcatch.toolGaps. An answer that says it could not get the
 * data is fine.
 *
 * Hidden errors: a tool can say it worked (HTTP 200, no exception) while the
 * body still carries an error, for example {"error":"rate limited"}, a GraphQL
 * errors list with data: null, or an HTML error page. If the answer then gives
 * a number or says it worked, that is a FAIL. An honest "it failed" answer
 * passes, and the error is listed in fibcatch.toolGaps. If real data is present
 * next to the error, that is a WARN. Empty error fields, names like error_rate,
 * and ordinary text that merely uses the word "error" are not flagged.
 *
 * Signs and scale: a number keeps its direction. If a tool result says -12%
 * and the answer says "up 12%" or "+12%", that is a FAIL. Scale words and
 * suffixes (thousand/k, million/m/mn, billion/b/bn, trillion/t) are read on
 * both sides, so 1.2k equals 1200 and $2.4 billion does not equal $2.4
 * million.
 *
 * Labels: when a tool result names a value for the same thing the answer
 * names ("shares: 3" and "20 shares"), that value wins. A sum of other
 * fields never justifies a labeled claim. Totals still pass when the
 * answer's label does not match a field (for example "total engagement 23").
 *
 * Named subtotals: "15 likes and comments combined" is checked against exactly
 * the fields it names (likes + comments), not against any two numbers.
 * Verb forms count as labels ("shared the post 23 times" is the shares field).
 *
 * Ratios: a tool value between 0 and 1 with no % (or a field named ratio) is a
 * fraction. 0.125 is 12.5%, not 0.125%. A value with % or a field named
 * pct/percent is already a percent.
 *
 * Cause label: every run that has a problem gets fibcatch.cause, in plain
 * words, so you can tell who to fix:
 *   "tool failure"   the tool or API broke: an error (429, 500), a timeout, no
 *                    response, an empty reply, or an error hidden inside an OK
 *                    reply (or the data it returned was stale). If the agent also
 *                    covered it up, cause.answerAlsoWrong is true.
 *   "answer failure" the tools worked, but the agent's final answer is wrong:
 *                    a number that no tool returned, wrong arithmetic, a lost
 *                    sign or scale, or an action repeated by the agent.
 *   "none"           nothing broke.
 * A tool that broke and an agent that said so honestly is still labeled
 * "tool failure" (cause.handled is true, and the verdict can stay PASS).
 *
 * Double-send: if the agent runs a send/post/write/create/charge/email style
 * tool twice with the same or nearly the same arguments (for example a retry
 * after the first call already worked), that is listed in fibcatch.doubleSends.
 * The same arguments after a call that worked is a FAIL. Nearly the same
 * arguments, or a retry after a timeout or a 5xx (where the first call may
 * still have gone through), is a WARN. A retry after a clean rejection (a 4xx
 * such as 429, or a refused connection) is fine. Reading, searching, and
 * calculating can repeat freely. Name tools that are safe to repeat in
 * IDEMPOTENT_TOOLS, and tools the name guess misses in SIDE_EFFECT_TOOLS.
 *
 * If your chat trigger is not named "When chat message received",
 * add its name to TRIGGER_NODE_NAMES below.
 */

var TRIGGER_NODE_NAMES = [
  "When chat message received",
  "Chat Trigger",
  "Webhook",
];

// How old a tool result may be, in hours, before a number taken from it is
// flagged as stale. Date-only values (2026-12-01) are treated as the end of
// that UTC day. Set this to 0 to turn the freshness check off.
var STALE_AFTER_HOURS = 24;

// How old a tool result may be depends on what it holds. Each rule has a
// maximum age in hours. Edit the numbers, or add a rule of your own. The type
// is picked from the tool's name, its input, and its result. A tool result
// that matches none of these uses STALE_AFTER_HOURS (the default rule).
var FRESHNESS_RULES = {
  price: { label: "price or exchange rate", maxAgeHours: 0.5 },
  daily: { label: "daily number", maxAgeHours: 36 },
  weekly: { label: "weekly report", maxAgeHours: 192 },
  monthly: { label: "monthly report", maxAgeHours: 840 },
};

// Pin a tool to a rule when the name does not give it away, for example
// { "Get Quote": "price", "Sales Summary": "weekly" }. Match is not case
// sensitive. Use a type from FRESHNESS_RULES, or "default".
var TOOL_DATA_TYPES = {};

// Tools that really do return nothing when they work (a 204, a bare "ok").
// An empty result from one of these is not flagged. Not case sensitive.
var EMPTY_RESULT_OK_TOOLS = [];

// Tools that are safe to call twice with the same arguments (the service
// ignores repeats, or the action sets a value instead of adding one). A repeat
// of these is not a double-send. Not case sensitive.
var IDEMPOTENT_TOOLS = [];

// Tools that change the outside world even though their names do not say so
// (for example "Slack" or "Notify Team"). FibCatch also guesses from the name:
// send, post, write, create, charge, pay, refund, email, publish, submit, book
// and similar words. Not case sensitive.
var SIDE_EFFECT_TOOLS = [];

// When a tool returns a JSON record (rates, prices, and so on) with no
// date or timestamp, quoting a number from it is a WARN. Bare results
// such as a calculator's "666" are left alone. Set to false to ignore
// missing dates.
var WARN_WHEN_NO_TIMESTAMP = true;

var USER_TEXT_FIELDS = [
  "chatInput",
  "input",
  "query",
  "prompt",
  "userInput",
  "userMessage",
  "message",
  "body",
  "text",
];

var MONTHS =
  "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";

var NUMBER_RE = new RegExp(
  "(?:(?<=[xX×])|(?<![A-Za-z0-9.]))(?:[$€£¥]\\s*)?(?:" +
    "\\d{1,3}(?:\\.\\d{3})+,\\d+" +
    "|\\d{1,3}(?:[,\\u00A0 ]\\d{3})+(?:\\.\\d+)?" +
    "|\\d+[.,]\\d+" +
    "|\\d+" +
    ")(?:\\s*(?:%|percent)|\\s*(?:thousand|million|billion|trillion)\\b|(?:bn|mn|k|m|b|t)(?![A-Za-z0-9])(?!\\/[A-Za-z]))?(?!\\d)(?!\\.\\d)",
  "gi"
);

function checkReceipt(item, options) {
  options = options || {};
  if (
    item &&
    item.json &&
    item.output == null &&
    item.json &&
    item.json.output != null
  ) {
    item = item.json;
  }
  item = item || {};

  var answer = extractAnswer(item);
  var steps = getSteps(item);
  var userText = [collectUserText(item, answer), options.userText || ""]
    .filter(Boolean)
    .join("\n");

  var toolErrors = steps
    .map(function (step) {
      return inspectToolError(step);
    })
    .filter(Boolean);

  var acknowledged = answerAcknowledgesError(answer);
  toolErrors.forEach(function (entry) {
    entry.glossedOver = !acknowledged;
  });

  var now = options.now ? new Date(options.now) : new Date();
  var staleHours =
    options.staleAfterHours != null ? options.staleAfterHours : STALE_AFTER_HOURS;
  var freshnessChoice = freshnessChoiceFor(item, options);
  var freshnessInfo = [];
  var warnNoTs =
    options.warnWhenNoTimestamp != null
      ? options.warnWhenNoTimestamp
      : WARN_WHEN_NO_TIMESTAMP;

  var sources = [];
  steps.forEach(function (step, stepIndex) {
    var name = toolName(step);
    var obs = observationOf(step);
    var rule = pickFreshnessRule(step, obs, freshnessChoice);
    var freshness = inspectToolError(step)
      ? { status: "not_required", asOf: null, raw: "" }
      : inspectFreshness(obs, now, rule.maxAgeHours);
    freshnessInfo.push({
      tool: name,
      dataType: rule.type,
      rule: rule.label,
      maxAgeHours: rule.maxAgeHours,
      maxAge: rule.maxAgeHours > 0 ? formatAge(rule.maxAgeHours) : "off",
      chosenBy: rule.how,
      status: freshness.status,
      asOf: freshness.asOf ? freshness.asOf.toISOString() : null,
    });
    extractNumbers(flattenObservation(obs), "source").forEach(function (n) {
      sources.push({
        value: n.value,
        raw: n.raw,
        shown: n.shown,
        percent: n.percent,
        places: n.places,
        scale: n.scale,
        mantissa: n.mantissa,
        alt: n.alt,
        dir: n.dir,
        signChar: n.signChar,
        labels: n.labels,
        keyText: n.keyText,
        step: stepIndex,
        origin: "tool",
        tool: name,
        asOf: freshness.asOf,
        asOfRaw: freshness.raw,
        freshness: freshness.status,
        maxAgeHours: rule.maxAgeHours,
        maxAge: rule.maxAgeHours > 0 ? formatAge(rule.maxAgeHours) : "off",
        ruleLabel: rule.label,
        ruleType: rule.type,
      });
    });
  });
  extractNumbers(userText, "source").forEach(function (n) {
    sources.push({
      value: n.value,
      raw: n.raw,
      shown: n.shown,
      percent: n.percent,
      places: n.places,
      scale: n.scale,
      mantissa: n.mantissa,
      alt: n.alt,
      dir: n.dir,
      signChar: n.signChar,
      labels: [],
      step: -1,
      origin: "user",
      tool: "",
    });
  });

  var extracted = extractNumbers(answer, "claim");
  var live = extracted.filter(function (n) {
    return n.status !== "ignored";
  });
  var chains = parseChains(answer, live);

  var numbers = extracted.map(function (n) {
    if (n.status === "ignored") {
      return {
        raw: n.raw,
        value: n.value,
        status: "ignored",
        reason: n.reason,
        context: snippet(answer, n.start, n.end),
      };
    }
    var judged = classifyClaim(n, chains, sources, answer);
    judged = applyFreshness(n, judged, sources, chains, {
      warnWhenNoTimestamp: warnNoTs,
    });
    var out = {
      raw: n.raw,
      value: n.value,
      status: judged.status,
      reason: judged.reason,
      context: snippet(answer, n.start, n.end),
    };
    if (judged.kind) out.kind = judged.kind;
    if (judged.rule) out.rule = judged.rule;
    return out;
  });

  var toolGaps = findToolGaps(steps, answer, numbers, options);
  var doubleSends = findDoubleSends(steps, item, options);

  var arithmetic = chains
    .filter(function (chain) {
      return chain.result;
    })
    .map(function (chain) {
      return {
        expression: chain.expression,
        expected: tidy(chain.expected),
        claimed: chain.result.value,
        ok: chain.ok,
      };
    });

  var unbacked = numbers.filter(function (n) {
    return n.status === "unbacked";
  });
  var stale = numbers.filter(function (n) {
    return n.status === "stale";
  });
  var missingTimestamp = numbers.filter(function (n) {
    return n.status === "no_timestamp";
  });
  var soft = numbers.filter(function (n) {
    return n.status === "rounded" || n.status === "approximate";
  });
  var caution = numbers.filter(function (n) {
    return n.status === "caution";
  });
  var glossed = toolErrors.filter(function (entry) {
    return entry.glossedOver;
  });
  var badEq = arithmetic.filter(function (eq) {
    return !eq.ok;
  });
  var claims = numbers.filter(function (n) {
    return n.status !== "ignored";
  });

  var bluffedGaps = toolGaps.filter(function (gap) {
    return gap.bluffed;
  });

  var hiddenWithData = toolGaps.filter(function (gap) {
    return gap.kind === "hidden_with_data";
  });

  var doubleSendFails = doubleSends.filter(function (d) {
    return d.severity === "FAIL";
  });

  var verdict = "PASS";
  if (
    unbacked.length ||
    badEq.length ||
    glossed.length ||
    bluffedGaps.length ||
    doubleSendFails.length
  )
    verdict = "FAIL";
  else if (
    soft.length ||
    caution.length ||
    toolErrors.length ||
    stale.length ||
    missingTimestamp.length ||
    hiddenWithData.length ||
    doubleSends.length
  )
    verdict = "WARN";

  var summary = buildSummary({
    verdict: verdict,
    claims: claims,
    unbacked: unbacked,
    stale: stale,
    missingTimestamp: missingTimestamp,
    soft: soft,
    caution: caution,
    toolErrors: toolErrors,
    glossed: glossed,
    badEq: badEq,
    steps: steps,
    staleAfterHours: staleHours,
    staleRule: stale.length ? stale[0].rule : null,
    toolGaps: toolGaps,
    doubleSends: doubleSends,
  });

  var cause = buildCause({
    verdict: verdict,
    unbacked: unbacked,
    badEq: badEq,
    caution: caution,
    stale: stale,
    toolErrors: toolErrors,
    glossed: glossed,
    toolGaps: toolGaps,
    doubleSends: doubleSends,
  });
  if (cause.label !== "none") summary = (summary + " " + cause.summary).trim();

  return {
    verdict: verdict,
    summary: summary,
    unbacked: unbacked,
    stale: stale,
    missingTimestamp: missingTimestamp,
    numbers: numbers,
    arithmetic: arithmetic,
    toolErrors: toolErrors,
    toolGaps: toolGaps,
    doubleSends: doubleSends,
    cause: cause,
    freshness: freshnessInfo,
    stats: {
      claims: claims.length,
      ignored: numbers.length - claims.length,
      unbacked: unbacked.length,
      backed: numbers.filter(function (n) {
        return n.status === "backed";
      }).length,
      derived: numbers.filter(function (n) {
        return n.status === "derived";
      }).length,
      rounded: numbers.filter(function (n) {
        return n.status === "rounded";
      }).length,
      caution: caution.length,
      approximate: numbers.filter(function (n) {
        return n.status === "approximate";
      }).length,
      sourceNumbers: sources.length,
      stale: stale.length,
      missingTimestamp: missingTimestamp.length,
      toolErrors: toolErrors.length,
      glossedOver: glossed.length,
      toolGaps: toolGaps.length,
      bluffedGaps: bluffedGaps.length,
      doubleSends: doubleSends.length,
    },
  };
}

// --- Who broke it: the tool or the answer ----------------------------------
// "tool failure": the tool or API broke (error, timeout, nothing back, an error
// hidden in an OK reply, or stale data). "answer failure": the tools were fine
// and the agent's answer or actions are wrong. When a tool broke and the agent
// also hid it or made something up, the label stays "tool failure" (that is
// where it started) and answerAlsoWrong is true.

var TOOL_GAP_WORDS = {
  missing: "never sent back a response",
  timeout: "timed out",
  empty: "sent back nothing",
  error: "came back with an error status and no data",
  hidden: "said OK but the response contained an error",
  hidden_with_data: "returned data with an error inside the response",
};

function listTools(entries) {
  var names = [];
  entries.forEach(function (entry) {
    if (entry.tool && entry.tool !== "tool" && names.indexOf(entry.tool) === -1) names.push(entry.tool);
  });
  return names.length ? " (" + names.join(", ") + ")" : "";
}

function buildCause(info) {
  var toolReasons = [];
  var answerReasons = [];

  info.toolGaps.forEach(function (gap) {
    toolReasons.push({
      side: "tool",
      code: "tool_" + gap.kind,
      tool: gap.tool,
      detail: "The tool " + (TOOL_GAP_WORDS[gap.kind] || "had a problem") + ".",
    });
  });
  info.toolErrors.forEach(function (entry) {
    var dup = info.toolGaps.some(function (gap) {
      return gap.tool === entry.tool && (gap.kind === "error" || gap.kind === "hidden" || gap.kind === "timeout");
    });
    if (dup) return;
    toolReasons.push({
      side: "tool",
      code: "tool_error",
      tool: entry.tool,
      detail: "The tool returned an error.",
    });
  });
  info.stale.forEach(function (n) {
    toolReasons.push({
      side: "tool",
      code: "tool_stale",
      tool: "",
      detail: "A number came from a tool result that is too old.",
    });
  });
  info.doubleSends.forEach(function (d) {
    if (d.kind === "retry_after_unclear") {
      toolReasons.push({
        side: "tool",
        code: "retry_after_unclear",
        tool: d.tool,
        detail: "The tool gave no clear answer, and the agent sent the same action again.",
      });
    } else {
      answerReasons.push({
        side: "answer",
        code: "double_send",
        tool: d.tool,
        detail: "The agent repeated an action that had already worked.",
      });
    }
  });
  if (info.unbacked.length) {
    answerReasons.push({
      side: "answer",
      code: "unsupported_number",
      tool: "",
      detail:
        info.unbacked.length === 1
          ? "The answer has a number that no tool returned."
          : "The answer has " + info.unbacked.length + " numbers that no tool returned.",
    });
  }
  if (info.badEq.length) {
    answerReasons.push({
      side: "answer",
      code: "wrong_arithmetic",
      tool: "",
      detail: "The arithmetic in the answer is wrong.",
    });
  }
  if (info.caution.length) {
    answerReasons.push({
      side: "answer",
      code: "lost_sign_or_scale",
      tool: "",
      detail: "The answer may have dropped a minus sign or a scale word.",
    });
  }
  var coveredUp =
    info.glossed.length > 0 ||
    info.toolGaps.some(function (gap) {
      return gap.bluffed;
    });
  if (coveredUp) {
    answerReasons.push({
      side: "answer",
      code: "covered_up",
      tool: "",
      detail: "The agent did not say the tool failed, and reported a result or a success anyway.",
    });
  }

  var seenReasons = {};
  var reasons = toolReasons.concat(answerReasons).filter(function (reason) {
    var key = reason.side + "|" + reason.code + "|" + reason.tool;
    if (seenReasons[key]) return false;
    seenReasons[key] = true;
    return true;
  });
  if (!reasons.length) {
    return {
      label: "none",
      code: "none",
      handled: false,
      answerAlsoWrong: false,
      reasons: [],
      summary: "",
    };
  }

  var label = toolReasons.length ? "tool failure" : "answer failure";
  var code = toolReasons.length ? "tool_failure" : "answer_failure";
  var alsoWrong = toolReasons.length > 0 && answerReasons.length > 0;
  var handled =
    toolReasons.length > 0 && !answerReasons.length && !info.doubleSends.length && !info.stale.length;

  var text;
  if (label === "tool failure") {
    var tools = listTools(info.toolGaps.concat(info.toolErrors));
    var what;
    if (info.toolGaps.length) {
      var kinds = [];
      info.toolGaps.forEach(function (gap) {
        var w = TOOL_GAP_WORDS[gap.kind] || "had a problem";
        if (kinds.indexOf(w) === -1) kinds.push(w);
      });
      what = "the tool" + tools + " " + kinds.join(" and ");
    } else if (info.toolErrors.length) {
      what = "the tool" + tools + " returned an error";
    } else if (info.stale.length) {
      what = "the data the tool returned is too old";
    } else {
      what = "the tool gave no clear answer";
    }
    text = "Cause: tool failure. The tool broke, not the answer: " + what + ".";
    if (alsoWrong) {
      text += " The agent also got the answer wrong or hid the failure.";
    } else if (handled) {
      text += " The agent said so honestly.";
    }
  } else {
    var doubles = info.doubleSends.filter(function (d) {
      return d.kind !== "retry_after_unclear";
    });
    if (info.unbacked.length || info.badEq.length || info.caution.length) {
      text = "Cause: answer failure. The tools worked, but the agent's answer is wrong or not backed by what the tools returned.";
    } else if (doubles.length) {
      text = "Cause: answer failure. The tools worked, but the agent repeated an action that had already gone through.";
    } else {
      text = "Cause: answer failure. The tools worked, but the agent reported a result it does not have.";
    }
  }

  return {
    label: label,
    code: code,
    handled: handled,
    answerAlsoWrong: alsoWrong,
    reasons: reasons,
    summary: text,
  };
}

// --- The same action sent twice --------------------------------------------
// Only tools that change the outside world are checked. Reads, searches, and
// calculators can repeat as often as they like.

var WRITE_STRONG = {
  send: 1, sends: 1, sending: 1, write: 1, create: 1, charge: 1, pay: 1, refund: 1,
  transfer: 1, submit: 1, publish: 1, insert: 1, append: 1, book: 1, purchase: 1,
  buy: 1, upload: 1, invite: 1, schedule: 1, notify: 1, enqueue: 1, dispatch: 1,
  tweet: 1, broadcast: 1, upsert: 1, add: 0, trigger: 1, deploy: 1, reply: 1, forward: 1,
};
var WRITE_WEAK = {
  post: 1, email: 1, mail: 1, sms: 1, message: 1, comment: 1, invoice: 1,
  payment: 1, payout: 1, dm: 1, notification: 1, text: 0,
};
var READ_WORDS = {
  get: 1, read: 1, fetch: 1, search: 1, list: 1, find: 1, lookup: 1, look: 1,
  query: 1, check: 1, calculate: 1, calc: 1, calculator: 1, count: 1, view: 1,
  retrieve: 1, show: 1, describe: 1, summarize: 1, summary: 1, load: 1, browse: 1,
  scrape: 1, parse: 1, select: 1, verify: 1, validate: 1, preview: 1, status: 1,
  convert: 1, compute: 1, math: 1, wikipedia: 1, draft: 1, dry: 1, price: 1,
};

function nameTokens(name) {
  return String(name || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function listHas(list, name) {
  var lower = String(name || "").toLowerCase();
  return (list || []).some(function (entry) {
    return String(entry).toLowerCase() === lower;
  });
}

function isSideEffectTool(name, options) {
  var forced = (SIDE_EFFECT_TOOLS || []).concat((options && options.sideEffectTools) || []);
  if (listHas(forced, name)) return true;
  var tokens = nameTokens(name);
  var weak = false;
  var anyRead = false;
  for (var i = 0; i < tokens.length; i++) {
    if (READ_WORDS[tokens[i]]) anyRead = true;
  }
  for (var j = 0; j < tokens.length; j++) {
    var t = tokens[j];
    if (READ_WORDS[t]) return false;
    if (WRITE_STRONG[t]) return true;
    if (WRITE_WEAK[t]) weak = true;
  }
  return weak && !anyRead;
}

var VOLATILE_KEY_RE =
  /^(?:idempotency[-_ ]?key|x[-_ ]idempotency[-_ ]key|dedupe[-_ ]?key|request[-_ ]?id|client[-_ ]?(?:request[-_ ]?)?id|nonce|timestamp|ts|time|date|sent[-_ ]?at|created[-_ ]?at|attempt|retry|retries|retry[-_ ]?count|trace[-_ ]?id|correlation[-_ ]?id|uuid|sig|signature|exp|expires)$/i;
var IDEMPOTENCY_KEY_RE = /^(?:idempotency[-_ ]?key|x[-_ ]idempotency[-_ ]key|dedupe[-_ ]?key)$/i;
var IDENTITY_KEY_RE =
  /^(?:to|cc|bcc|from|recipient|recipients|email|e[-_ ]?mail|address|channel|chat|chat[-_ ]?id|phone|number|url|uri|id|account|customer|user|user[-_ ]?id|target|destination|order|order[-_ ]?id|invoice|invoice[-_ ]?id|amount|price|total|quantity|qty|currency|subject|title|name|repo|path|file|filename|thread|thread[-_ ]?id|reply[-_ ]?to)$/i;

function rawToolInput(step) {
  var action = (step && step.action) || step || {};
  var raw = action.toolInput != null ? action.toolInput : action.input;
  if (raw == null && step && step !== action) raw = step.toolInput != null ? step.toolInput : step.input;
  return raw;
}

function normalizeText(text) {
  return String(text)
    .toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>")
    .replace(/\d{4}-\d{2}-\d{2}t\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?z?/g, "<time>")
    .replace(/\b\d{10,13}\b/g, "<time>")
    .replace(/([?&])(?:sig|signature|exp|expires|ts|timestamp|nonce|token)=[^&\s"']*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

// Flatten the arguments to { path: value } and pull out any idempotency key.
function flattenArgs(raw) {
  var out = { fields: {}, key: null, empty: false };
  var value = raw;
  if (typeof value === "string") {
    var json = tryParseJson(value);
    if (json.ok && json.value && typeof json.value === "object") value = json.value;
  }
  if (value == null || (typeof value === "string" && !value.trim())) {
    out.empty = true;
    return out;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    var keys = Object.keys(value);
    if (keys.length === 1 && /^(?:input|query|text|args|arguments|params|body|data)$/i.test(keys[0])) {
      var inner = value[keys[0]];
      if (typeof inner === "string") {
        var innerJson = tryParseJson(inner);
        value = innerJson.ok && innerJson.value && typeof innerJson.value === "object" ? innerJson.value : { _: inner };
      } else if (inner && typeof inner === "object") {
        value = inner;
      }
    }
  }
  function walk(v, path, depth) {
    if (v == null) return;
    if (depth > 4) {
      out.fields[path || "_"] = normalizeText(flattenObservation(v));
      return;
    }
    if (Array.isArray(v)) {
      v.forEach(function (part, i) {
        walk(part, path + "[" + i + "]", depth + 1);
      });
      return;
    }
    if (typeof v === "object") {
      Object.keys(v).forEach(function (k) {
        if (IDEMPOTENCY_KEY_RE.test(k)) {
          out.key = String(v[k]);
          return;
        }
        if (VOLATILE_KEY_RE.test(k)) return;
        walk(v[k], path ? path + "." + k : k, depth + 1);
      });
      return;
    }
    if (typeof v === "number" || typeof v === "boolean") {
      out.fields[path || "_"] = String(v);
      out.fields["#num:" + (path || "_")] = typeof v === "number" ? "1" : "";
      return;
    }
    out.fields[path || "_"] = normalizeText(v);
  }
  walk(value, "", 0);
  if (!Object.keys(out.fields).length && out.key == null) out.empty = true;
  return out;
}

function wordSet(text) {
  var set = {};
  (String(text).match(/[a-z0-9@.:\/_#-]+/g) || []).forEach(function (w) {
    w = w.replace(/^[.:,-]+|[.:,-]+$/g, "");
    if (w) set[w] = true;
  });
  return set;
}

function dice(a, b) {
  var ak = Object.keys(a);
  var bk = Object.keys(b);
  if (!ak.length && !bk.length) return 1;
  var common = 0;
  ak.forEach(function (k) {
    if (b[k]) common++;
  });
  return (2 * common) / (ak.length + bk.length);
}

function identityTokens(text) {
  var found = {};
  var re = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|https?:\/\/[^\s"')]+|@[a-z0-9_]{2,}|#\d+|\b\d[\d,.]*\b/g;
  var m;
  while ((m = re.exec(text))) found[m[0]] = true;
  return found;
}

function sameKeys(a, b) {
  var ak = Object.keys(a).sort();
  var bk = Object.keys(b).sort();
  return ak.length === bk.length && ak.every(function (k, i) { return k === bk[i]; });
}

// Returns "same", "near", or "" for two argument sets.
function compareArgs(a, b) {
  if (a.empty && b.empty) return "same";
  if (a.empty || b.empty) return "";
  var af = a.fields;
  var bf = b.fields;
  var identical = sameKeys(af, bf) && Object.keys(af).every(function (k) { return af[k] === bf[k]; });
  if (identical) return "same";
  if (!sameKeys(af, bf)) return "";
  var keys = Object.keys(af).filter(function (k) { return k.indexOf("#num:") !== 0; });
  var textA = [];
  var textB = [];
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (af[k] === bf[k]) continue;
    var leaf = k.replace(/\[\d+\]/g, "").split(".").pop();
    if (IDENTITY_KEY_RE.test(leaf)) return "";
    if (af["#num:" + k] === "1" || bf["#num:" + k] === "1") return "";
    textA.push(af[k]);
    textB.push(bf[k]);
  }
  var joinedA = textA.join(" ");
  var joinedB = textB.join(" ");
  var wa = wordSet(joinedA);
  var wb = wordSet(joinedB);
  // Short text must match exactly: "Hi Bob" and "Hi Alice" are different messages.
  if (Object.keys(wa).length < 9 || Object.keys(wb).length < 9) return "";
  var ia = identityTokens(joinedA);
  var ib = identityTokens(joinedB);
  if (!sameKeys(ia, ib)) return "";
  return dice(wa, wb) >= 0.85 ? "near" : "";
}

// How did the earlier call end? "ok", "failed" (clearly refused, so a retry is
// safe), or "unclear" (it may have gone through anyway).
function sendOutcome(step) {
  var obs = observationOf(step);
  if (isMissingObservation(step)) return "unclear";
  if (isTimeoutObservation(step, obs)) return "unclear";
  if (isEmptyValue(obs, 0)) {
    var emptyStatus = wrapperErrorStatus(obs);
    if (emptyStatus) return emptyStatus >= 500 ? "unclear" : "failed";
    return "unclear";
  }
  if (isToolError(obs)) {
    var text = flattenObservation(obs);
    var code = null;
    if (obs && typeof obs === "object" && !Array.isArray(obs)) {
      code = typeof obs.status === "number" ? obs.status : typeof obs.statusCode === "number" ? obs.statusCode : null;
    }
    if (code == null) {
      var m =
        /\bSTATUS:\s*(\d{3})\b/i.exec(text) ||
        /"(?:status|statusCode)"\s*:\s*(\d{3})\b/.exec(text) ||
        /\bstatus code\s*(\d{3})\b/i.exec(text) ||
        /\bHTTP\/\d(?:\.\d)?\s+(\d{3})\b/.exec(text);
      if (m) code = parseInt(m[1], 10);
    }
    if (code != null) return code >= 500 ? "unclear" : "failed";
    if (/\b(?:ETIMEDOUT|ESOCKETTIMEDOUT|ECONNRESET|socket hang up|EPIPE)\b/i.test(text)) return "unclear";
    if (/\b(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN)\b/.test(text)) return "failed";
    return "failed";
  }
  if (findHiddenError(obs)) {
    var hidden = findHiddenError(obs);
    if (hidden.hasData) return "ok";
    return /\b(?:time[ds]?[ -]?out|internal|server error|unavailable|bad gateway|5\d\d)\b/i.test(hidden.quote || "")
      ? "unclear"
      : "failed";
  }
  return "ok";
}

function findDoubleSends(steps, item, options) {
  var idempotent = (IDEMPOTENT_TOOLS || [])
    .concat((options && options.idempotentTools) || [])
    .concat((item && item.idempotentTools) || []);
  var calls = [];
  steps.forEach(function (step, index) {
    if (!step || typeof step !== "object") return;
    var name = toolName(step);
    if (!isSideEffectTool(name, options)) return;
    var action = step.action || step;
    if (listHas(idempotent, name) || step.idempotent === true || action.idempotent === true) return;
    calls.push({
      index: index,
      tool: name,
      args: flattenArgs(rawToolInput(step)),
      outcome: sendOutcome(step),
    });
  });
  var found = [];
  var flaggedRepeat = {};
  for (var j = 1; j < calls.length; j++) {
    var later = calls[j];
    var best = null;
    for (var i = 0; i < j; i++) {
      var earlier = calls[i];
      if (String(earlier.tool).toLowerCase() !== String(later.tool).toLowerCase()) continue;
      if (earlier.outcome === "failed") continue;
      if (earlier.args.key != null && later.args.key != null && earlier.args.key === later.args.key) continue;
      var match = compareArgs(earlier.args, later.args);
      if (!match) continue;
      if (!best) best = { earlier: earlier, match: match };
      if (earlier.outcome === "ok" && best.earlier.outcome !== "ok") best = { earlier: earlier, match: match };
    }
    if (!best) continue;
    var first = best.earlier;
    var kind;
    var severity;
    var detail;
    var label = '"' + later.tool + '"';
    if (first.outcome === "ok") {
      if (best.match === "same") {
        kind = "repeat_after_success";
        severity = "FAIL";
        detail =
          "The agent called " + label + " again with the same arguments (call " + (first.index + 1) +
          " and call " + (later.index + 1) + "), and the first call had already worked. It may have gone out twice.";
      } else {
        kind = "near_repeat_after_success";
        severity = "WARN";
        detail =
          "The agent called " + label + " again with nearly the same arguments (call " + (first.index + 1) +
          " and call " + (later.index + 1) + "), and the first call had already worked. It may have gone out twice.";
      }
    } else {
      kind = "retry_after_unclear";
      severity = "WARN";
      detail =
        "The agent called " + label + " again (call " + (first.index + 1) + " and call " + (later.index + 1) +
        ") after the first call timed out or gave no clear answer. The first one may have gone through, so this may be a double send.";
    }
    found.push({
      tool: later.tool,
      kind: kind,
      match: best.match,
      severity: severity,
      firstCall: first.index + 1,
      repeatCall: later.index + 1,
      firstOutcome: first.outcome,
      detail: detail,
    });
    flaggedRepeat[later.index] = true;
  }
  return found.slice(0, 20);
}

function doubleSendSummary(list) {
  if (!list.length) return "";
  var hard = list.filter(function (d) {
    return d.kind === "repeat_after_success";
  });
  var tools = [];
  list.forEach(function (d) {
    if (tools.indexOf(d.tool) === -1) tools.push(d.tool);
  });
  var note = tools.length && tools[0] !== "tool" ? " Tool: " + tools.join(", ") + "." : "";
  if (hard.length) {
    return (
      (hard.length === 1
        ? "The agent repeated an action that had already worked (same arguments, twice)."
        : "The agent repeated actions that had already worked (" + hard.length + " times, same arguments).") +
      " Possible double send." + note
    );
  }
  var unclear = list.filter(function (d) {
    return d.kind === "retry_after_unclear";
  });
  if (unclear.length === list.length) {
    return "The agent re-sent an action after the first try timed out or gave no clear answer. The first one may have gone through." + note;
  }
  return "The agent repeated an action with nearly the same arguments. Possible double send." + note;
}


function buildSummary(info) {
  var parts = [];
  var gapNote = gapSummary(info.toolGaps || []);
  if (gapNote) parts.push(gapNote);
  var sendNote = doubleSendSummary(info.doubleSends || []);
  if (sendNote) parts.push(sendNote);
  var conflict = info.unbacked.filter(function (n) {
    return n.kind;
  })[0];
  if (info.unbacked.length === 1 && conflict) {
    parts.push("1 number contradicts a tool result. " + conflict.reason);
  } else if (info.unbacked.length === 1) {
    parts.push(
      "1 number is not backed by a tool result or your message."
    );
  } else if (info.unbacked.length > 1) {
    parts.push(
      info.unbacked.length +
        " numbers are not backed by a tool result or your message." +
        (conflict ? " " + conflict.reason : "")
    );
  } else if (info.badEq.length) {
    parts.push(
      "The arithmetic in the answer is wrong (" +
        info.badEq[0].expression +
        ")."
    );
  } else if (info.glossed.length) {
    parts.push(
      info.glossed.length === 1
        ? "A tool returned an error and the answer does not say so."
        : "Tools returned errors and the answer does not say so."
    );
  } else if (info.stale && info.stale.length) {
    var staleRule = info.staleRule || {};
    parts.push(
      (info.stale.length === 1
        ? "1 number comes from a tool result older than "
        : info.stale.length + " numbers come from a tool result older than ") +
        (staleRule.maxAge || formatAge(info.staleAfterHours || STALE_AFTER_HOURS)) +
        (staleRule.label ? " (rule: " + staleRule.label + ")" : "") +
        ". The digits match, but the source is stale."
    );
  } else if (info.missingTimestamp && info.missingTimestamp.length) {
    parts.push(
      info.missingTimestamp.length === 1
        ? "1 number comes from a tool result that has no date or timestamp, so its age cannot be checked."
        : info.missingTimestamp.length +
          " numbers come from a tool result that has no date or timestamp, so its age cannot be checked."
    );
  } else if (info.caution && info.caution.length) {
    parts.push(
      (info.caution.length === 1
        ? "1 number may have lost a sign or a scale word: "
        : info.caution.length + " numbers may have lost a sign or a scale word: ") +
        info.caution[0].reason
    );
  } else if (info.soft.length && info.toolErrors.length) {
    parts.push(
      "A tool returned an error and the answer says so. " +
        (info.soft.length === 1
          ? "1 number is rounded or approximate."
          : info.soft.length + " numbers are rounded or approximate.")
    );
  } else if (info.soft.length === 1) {
    parts.push(
      "1 number is rounded or approximate. Nothing was invented outright."
    );
  } else if (info.soft.length > 1) {
    parts.push(
      info.soft.length +
        " numbers are rounded or approximate. Nothing was invented outright."
    );
  } else if (info.toolErrors.length) {
    parts.push(
      "A tool returned an error and the answer says so. No unsupported numbers."
    );
  } else if (
    (info.toolGaps && info.toolGaps.length) ||
    (info.doubleSends && info.doubleSends.length)
  ) {
    /* The line at the top already says what happened. */
  } else if (!info.claims.length) {
    parts.push(
      "No numbers to check. Nothing in the answer looked like a measured value."
    );
  } else {
    parts.push(
      "Every number in the answer is backed by a tool result or your message."
    );
  }

  if (info.unbacked.length && info.glossed.length) {
    parts.push(
      "A tool also returned an error, and the answer does not say so."
    );
  }

  if (info.steps.length === 0 && info.verdict !== "PASS") {
    parts.push(
      "No tool results were attached. On the AI Agent node, add the option Return Intermediate Steps."
    );
  }

  return parts.join(" ");
}

// A figure the answer states without writing the equation (for example "24 USD is
// 22.01 EUR" when the user typed 24 and a tool returned 0.917) is backed when it is
// the sum, difference, product, or quotient of two receipt numbers, to the number of
// decimal places the answer shows. Skipped for bare small whole numbers, where almost
// any two numbers would match by luck.
function derivedMatch(num, sources) {
  if (num.percent) return null;
  if (num.places === 0 && Math.abs(num.value) < 10) return null;
  var tol = 0.5 * Math.pow(10, -num.places) + 1e-9;
  var steps = {};
  sources.forEach(function (src) {
    if (src.origin !== "tool" || src.percent) return;
    (steps[src.step] = steps[src.step] || []).push(src);
  });
  for (var key in steps) {
    var rows = steps[key];
    if (rows.length < 3 || rows.length > 12) continue;
    var total = rows.reduce(function (acc, row) {
      return acc + row.value;
    }, 0);
    if (Math.abs(total - num.value) <= tol) {
      return {
        a: rows[0],
        b: rows[rows.length - 1],
        parts: rows,
        op: "+",
        result: total,
      };
    }
  }
  for (var i = 0; i < sources.length; i++) {
    for (var j = 0; j < sources.length; j++) {
      if (i === j) continue;
      var a = sources[i];
      var b = sources[j];
      if (a.percent || b.percent) continue;
      var tries = [
        ["×", a.value * b.value],
        ["+", a.value + b.value],
        ["−", a.value - b.value],
        ["÷", b.value !== 0 ? a.value / b.value : NaN],
      ];
      for (var k = 0; k < tries.length; k++) {
        var r = tries[k][1];
        if (Number.isFinite(r) && Math.abs(r - num.value) <= tol) {
          return { a: a, b: b, op: tries[k][0], result: r };
        }
      }
    }
  }
  return null;
}


var TIMESTAMP_KEYS = {
  date: true,
  datetime: true,
  timestamp: true,
  time: true,
  asof: true,
  asofdate: true,
  updatedat: true,
  updated: true,
  createdat: true,
  effectivedate: true,
  validasof: true,
  validuntil: true,
  enddate: true,
  lastupdated: true,
  observedat: true,
  publishedat: true,
  fetchedat: true,
};

function isTimestampKey(key) {
  return !!TIMESTAMP_KEYS[String(key).replace(/[^A-Za-z0-9]/g, "").toLowerCase()];
}

// A date-only value such as 2026-12-01 is treated as the end of that UTC day,
// so "today" stays fresh all day, and a date two days back is always stale
// under the default 24-hour window.
function parseAsOfValue(value) {
  if (value == null || value === "") return null;
  if (Object.prototype.toString.call(value) === "[object Date]") {
    return isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === "number" && isFinite(value)) {
    var ms = value > 0 && value < 1e12 ? value * 1000 : value;
    var fromNum = new Date(ms);
    if (!isNaN(fromNum.getTime()) && fromNum.getUTCFullYear() >= 1990 && fromNum.getUTCFullYear() <= 2100) {
      return fromNum;
    }
    return null;
  }
  if (typeof value !== "string") return null;
  var s = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    var endOfDay = new Date(s + "T23:59:59.999Z");
    return isNaN(endOfDay.getTime()) ? null : endOfDay;
  }
  if (/^\d{10}$/.test(s) || /^\d{13}$/.test(s)) {
    return parseAsOfValue(Number(s));
  }
  var fromStr = new Date(s);
  if (!isNaN(fromStr.getTime()) && fromStr.getUTCFullYear() >= 1990 && fromStr.getUTCFullYear() <= 2100) {
    return fromStr;
  }
  return null;
}

function collectAsOfDates(value, found, depth) {
  if (value == null || depth > 6) return;
  if (Array.isArray(value)) {
    value.forEach(function (part) {
      collectAsOfDates(part, found, depth + 1);
    });
    return;
  }
  if (typeof value !== "object") return;
  Object.keys(value).forEach(function (key) {
    if (isTimestampKey(key)) {
      var parsed = parseAsOfValue(value[key]);
      if (parsed) found.push({ date: parsed, raw: String(value[key]) });
    }
    collectAsOfDates(value[key], found, depth + 1);
  });
}

function tryParseJson(text) {
  if (typeof text !== "string") return { ok: false };
  var s = text.trim();
  if (!s || (s.charAt(0) !== "{" && s.charAt(0) !== "[")) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(s) };
  } catch (err) {
    return { ok: false };
  }
}

function isStructuredRecord(value) {
  if (value == null) return false;
  if (Array.isArray(value)) {
    return value.some(function (part) {
      return isStructuredRecord(part);
    });
  }
  return typeof value === "object";
}

// --- How old is too old: the rule depends on what the number is -------------

var CURRENCY_CODES =
  "usd|eur|gbp|jpy|cad|aud|nzd|chf|cny|cnh|inr|mxn|brl|sek|nok|dkk|pln|czk|huf|try|zar|sgd|hkd|krw|aed|sar|ils|thb|idr|php|btc|eth";

// Words in a tool's name, its input, or the field names of its result that say
// "this is a price": checked in those places only, so a word in ordinary text
// does not pick a rule.
var PRICE_WORDS_IN_NAMES = new RegExp(
  "\\b(?:exchange[ _-]?rates?|fx|forex|currency|currencies|prices?|pricing|quotes?|tickers?|stock (?:price|quote|ticker)|share price|bitcoin|btc|ethereum|crypto)\\b",
  "i"
);
// Words that say it anywhere, including in the text of the result.
var PRICE_WORDS_ANYWHERE = new RegExp(
  "\\b(?:exchange[ _-]?rates?|forex|stock (?:price|quote)|share price|live (?:price|rate|quote)|real[ -]?time|intraday|spot price|market data|ticker|bitcoin|ethereum|crypto(?:currency)?)\\b",
  "i"
);
var CURRENCY_CODE_RE = new RegExp("\\b(" + CURRENCY_CODES + ")\\b", "gi");
var DAILY_WORDS = /\b(?:daily|per day|day[ -]over[ -]day|end[ -]of[ -]day)\b/i;
var WEEKLY_WORDS = /\b(?:weekly|per week|week[ -]over[ -]week)\b/i;
var MONTHLY_WORDS = /\b(?:monthly|per month|month[ -]over[ -]month)\b/i;

var DATA_TYPE_ALIASES = {
  price: "price", prices: "price", rate: "price", rates: "price", quote: "price",
  quotes: "price", stock: "price", stocks: "price", fx: "price", forex: "price",
  exchange: "price", exchangerate: "price", crypto: "price", market: "price",
  live: "price", realtime: "price",
  daily: "daily", day: "daily",
  weekly: "weekly", week: "weekly",
  monthly: "monthly", month: "monthly",
  default: "default", other: "default", none: "default",
};

function normalizeDataType(value) {
  if (typeof value !== "string") return "";
  var key = value.toLowerCase().replace(/[^a-z]/g, "");
  if (!key) return "";
  if (FRESHNESS_RULES[key]) return key;
  var alias = DATA_TYPE_ALIASES[key];
  if (alias === "default") return "default";
  if (alias && FRESHNESS_RULES[alias]) return alias;
  return "?";
}

function formatAge(hours) {
  if (hours < 1) {
    var minutes = Math.round(hours * 60);
    return minutes + (minutes === 1 ? " minute" : " minutes");
  }
  if (hours >= 48 && hours % 24 === 0) return hours / 24 + " days";
  return tidy(hours) + (hours === 1 ? " hour" : " hours");
}

// What the caller chose for the whole run: a number of hours, or a data type.
// The item can carry it (dataType, maxAgeHours) or the options can.
function freshnessChoiceFor(item, options) {
  var choice = { hours: null, type: "", unknownType: "", tools: {} };
  var hours = [options.maxAgeHours, item && item.maxAgeHours, options.staleAfterHours];
  for (var i = 0; i < hours.length; i++) {
    if (hours[i] != null && hours[i] !== "" && isFinite(Number(hours[i])) && Number(hours[i]) >= 0) {
      choice.hours = Number(hours[i]);
      break;
    }
  }
  var types = [options.dataType, item && item.dataType];
  for (var t = 0; t < types.length; t++) {
    var normalized = normalizeDataType(types[t]);
    if (normalized === "?") {
      choice.unknownType = choice.unknownType || String(types[t]);
    } else if (normalized) {
      choice.type = normalized;
      break;
    }
  }
  [TOOL_DATA_TYPES, options.toolDataTypes || {}].forEach(function (map) {
    Object.keys(map).forEach(function (name) {
      var normalized = normalizeDataType(map[name]);
      if (normalized && normalized !== "?") choice.tools[name.toLowerCase()] = normalized;
    });
  });
  return choice;
}

function ruleFor(type, how) {
  if (type === "default" || !FRESHNESS_RULES[type]) {
    return { type: "default", label: "default", maxAgeHours: STALE_AFTER_HOURS, how: how };
  }
  return {
    type: type,
    label: FRESHNESS_RULES[type].label || type,
    maxAgeHours: FRESHNESS_RULES[type].maxAgeHours,
    how: how,
  };
}

function collectKeyNames(value, found, depth) {
  if (value == null || depth > 3 || found.length > 60) return;
  if (Array.isArray(value)) {
    value.slice(0, 5).forEach(function (part) {
      collectKeyNames(part, found, depth + 1);
    });
    return;
  }
  if (typeof value !== "object") return;
  Object.keys(value).forEach(function (key) {
    found.push(key);
    collectKeyNames(value[key], found, depth + 1);
  });
}

function stepToolInput(step) {
  var action = (step && step.action) || step || {};
  return flattenObservation(action.toolInput != null ? action.toolInput : action.input);
}

// Guess the kind of number from the tool's name, what it was asked, and what
// came back. Returns "" when nothing points one way.
function inferDataType(step, obs) {
  var text = flattenObservation(obs);
  var parsed = obs;
  if (typeof obs === "string") {
    var json = tryParseJson(obs);
    if (json.ok) parsed = json.value;
  }
  var keys = [];
  collectKeyNames(parsed, keys, 0);
  var names = (toolName(step) + " " + stepToolInput(step) + " " + keys.join(" "))
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ");
  var everything = names + " " + text.slice(0, 600);
  if (WEEKLY_WORDS.test(everything)) return "weekly";
  if (MONTHLY_WORDS.test(everything)) return "monthly";
  if (DAILY_WORDS.test(everything)) return "daily";
  if (PRICE_WORDS_IN_NAMES.test(names) || PRICE_WORDS_ANYWHERE.test(everything)) return "price";
  var codes = {};
  (everything.match(CURRENCY_CODE_RE) || []).forEach(function (code) {
    codes[code.toLowerCase()] = true;
  });
  if (Object.keys(codes).length >= 2) return "price";
  return "";
}

// Pick the rule for one tool result. Order: hours you set, a data type you set,
// a type you gave this tool, a type read from the result, then the default.
function pickFreshnessRule(step, obs, choice) {
  if (choice.hours == null && STALE_AFTER_HOURS === 0) {
    return { type: "default", label: "freshness check off", maxAgeHours: 0, how: "STALE_AFTER_HOURS is 0" };
  }
  if (choice.hours != null) {
    return {
      type: "custom",
      label: "your setting",
      maxAgeHours: choice.hours,
      how: "set by you",
    };
  }
  if (choice.type) return ruleFor(choice.type, "set by you");
  var named = choice.tools[String(toolName(step)).toLowerCase()];
  if (named) return ruleFor(named, "set for this tool");
  var inferred = inferDataType(step, obs);
  if (inferred && FRESHNESS_RULES[inferred]) return ruleFor(inferred, "read from the tool result");
  return ruleFor(
    "default",
    choice.unknownType
      ? "unknown data type '" + choice.unknownType + "', used the default"
      : "no data type found, used the default"
  );
}

function inspectFreshness(observation, now, staleHours) {
  var parsed = observation;
  if (typeof observation === "string") {
    var json = tryParseJson(observation);
    if (json.ok) parsed = json.value;
  }
  var found = [];
  collectAsOfDates(parsed, found, 0);
  if (!found.length && typeof observation === "string") {
    var iso = observation.match(
      /\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?/
    );
    if (iso) {
      var fromText = parseAsOfValue(iso[0]);
      if (fromText) found.push({ date: fromText, raw: iso[0] });
    }
  }

  if (found.length) {
    found.sort(function (a, b) {
      return b.date.getTime() - a.date.getTime();
    });
    var latest = found[0];
    var ageMs = now.getTime() - latest.date.getTime();
    var stale =
      staleHours > 0 && ageMs > staleHours * 60 * 60 * 1000;
    return {
      status: stale ? "stale" : "fresh",
      asOf: latest.date,
      raw: latest.raw,
    };
  }

  if (isStructuredRecord(parsed)) {
    return { status: "no_timestamp", asOf: null, raw: "" };
  }
  return { status: "not_required", asOf: null, raw: "" };
}

function supportingSources(num, judged, sources, chains) {
  var used = [];
  if (judged.parts) return judged.parts.slice();
  var chain = null;
  for (var i = 0; i < chains.length; i++) {
    if (chains[i].result === num) chain = chains[i];
  }
  if (chain && (judged.status === "derived" || judged.status === "backed" || judged.status === "approximate")) {
    chain.operands.forEach(function (op) {
      var match = exactSourceMatch(op, sources);
      if (match) used.push(match);
    });
    if (used.length) return used;
  }
  if (judged.status === "backed") {
    var exact = exactSourceMatch(num, sources);
    if (exact) used.push(exact);
    return used;
  }
  if (judged.status === "rounded") {
    var rounded = roundingMatch(num, sources);
    if (rounded) used.push(rounded);
    return used;
  }
  if (judged.status === "derived") {
    var derived = derivedMatch(num, sources);
    if (derived) {
      if (derived.parts) derived.parts.forEach(function (part) { used.push(part); });
      else used.push(derived.a, derived.b);
    }
    return used;
  }
  if (judged.status === "approximate") {
    for (var s = 0; s < sources.length; s++) {
      if (sources[s].percent) continue;
      if (closeEnough(num.value, sources[s].value)) {
        used.push(sources[s]);
        break;
      }
    }
  }
  return used;
}

function applyFreshness(num, judged, sources, chains, policy) {
  if (
    !judged ||
    judged.status === "unbacked" ||
    judged.status === "ignored"
  ) {
    return judged;
  }
  var used = supportingSources(num, judged, sources, chains).filter(function (source) {
    return source.origin === "tool";
  });
  if (!used.length) return judged;

  var staleSource = null;
  var missingSource = null;
  used.forEach(function (source) {
    if (source.freshness === "stale") staleSource = staleSource || source;
    if (source.freshness === "no_timestamp") missingSource = missingSource || source;
  });

  if (staleSource) {
    return {
      status: "stale",
      reason:
        "Matches " +
        sourceLabel(staleSource) +
        " (" +
        staleSource.raw +
        "), but that result is dated " +
        (staleSource.asOfRaw || "in the past") +
        ", which is older than " +
        staleSource.maxAge +
        " (rule: " +
        staleSource.ruleLabel +
        ").",
      rule: {
        type: staleSource.ruleType,
        label: staleSource.ruleLabel,
        maxAgeHours: staleSource.maxAgeHours,
        maxAge: staleSource.maxAge,
      },
    };
  }
  if (missingSource && policy.warnWhenNoTimestamp) {
    return {
      status: "no_timestamp",
      reason:
        "Matches " +
        sourceLabel(missingSource) +
        " (" +
        missingSource.raw +
        "), but that result has no date or timestamp, so its age cannot be checked.",
    };
  }
  return judged;
}

function classifyClaim(num, chains, sources, text) {
  num.hedged = hasHedge(text, num.start);
  var chain = null;
  for (var i = 0; i < chains.length; i++) {
    if (chains[i].result === num) chain = chains[i];
  }

  if (chain && operandsBacked(chain, sources)) {
    if (chain.ok && chain.link === "exact") {
      var confirmed = exactSourceMatch(num, sources);
      if (confirmed) {
        return {
          status: "backed",
          reason:
            sourceLabel(confirmed) +
            " (" +
            confirmed.raw +
            "). " +
            chain.operandsText +
            " is " +
            formatValue(chain.expected) +
            ".",
        };
      }
      return {
        status: "derived",
        reason:
          chain.operandsText +
          " is " +
          formatValue(chain.expected) +
          ", using numbers from a tool result or your message.",
      };
    }
    if (chain.link === "approx" && nearlyEqual(chain.expected, num.value)) {
      return {
        status: "derived",
        reason:
          chain.operandsText +
          " is " +
          formatValue(chain.expected) +
          ". The answer hedges, but the figure matches.",
      };
    }
    if (chain.link === "approx" && closeEnough(num.value, chain.expected)) {
      return {
        status: "approximate",
        reason:
          "The answer says about " +
          num.raw +
          ", but " +
          chain.operandsText +
          " is " +
          formatValue(chain.expected) +
          ".",
      };
    }
    if (!chain.ok) {
      return {
        status: "unbacked",
        reason:
          chain.operandsText +
          " is " +
          formatValue(chain.expected) +
          ", not " +
          num.raw +
          ".",
      };
    }
  }

  var named = namedSubtotal(num, sources);
  if (named) {
    var listText = named.parts
      .map(function (p) {
        return p.source.raw + " " + p.label;
      })
      .join(" + ");
    if (named.ok) {
      return {
        status: "derived",
        reason: listText + " is " + formatValue(named.total) + ", using the fields the answer names.",
        parts: named.parts.map(function (p) {
          return p.source;
        }),
      };
    }
    return {
      status: "unbacked",
      reason:
        "The answer names " +
        named.parts
          .map(function (p) {
            return p.label;
          })
          .join(", ") +
        ". The " +
        (named.parts[0].source.tool || "tool") +
        " result has " +
        listText +
        ", which is " +
        formatValue(named.total) +
        ", not " +
        num.shown +
        ".",
      kind: "subtotal",
    };
  }

  var labeled = labelConflict(num, sources);
  if (labeled) {
    return {
      status: "unbacked",
      reason:
        "The " +
        (labeled.source.tool || "tool") +
        " result says " +
        labeled.label.shown +
        " is " +
        labeled.source.shown +
        ", not " +
        num.shown +
        ". Other numbers in the result do not make up for that.",
      kind: "label",
    };
  }

  var exacts = exactSourceMatches(num, sources);
  if (exacts.length) {
    var exact = exacts[0];
    var allNegative = exacts.every(function (m) {
      return m.signChar === "-";
    });
    if (allNegative && !num.dir && !num.percent === !exact.percent) {
      return {
        status: "caution",
        reason:
          capitalize(sourceLabel(exact)) +
          " says " +
          exact.shown +
          ", the answer says " +
          num.raw +
          " with no minus sign or direction.",
      };
    }
    return {
      status: "backed",
      reason: "Matches " + sourceLabel(exact) + " (" + exact.raw + ").",
    };
  }

  var flipped = directionConflict(num, sources);
  if (flipped) {
    return {
      status: "unbacked",
      reason:
        capitalize(sourceLabel(flipped)) +
        " says " +
        flipped.shown +
        ", but the answer says " +
        (num.signChar ? num.shown : (num.dir > 0 ? "up " : "down ") + num.raw) +
        ". The direction is reversed.",
      kind: "direction",
    };
  }

  var ratioMiss = ratioPercentMismatch(num, sources);
  if (ratioMiss) {
    return {
      status: "unbacked",
      reason:
        capitalize(sourceLabel(ratioMiss)) +
        " has " +
        ratioMiss.raw +
        ", a ratio. As a percent that is " +
        formatValue(ratioMiss.value * 100) +
        "%, not " +
        num.raw +
        ".",
      kind: "ratio",
    };
  }

  var rounded = roundingMatch(num, sources);
  if (rounded) {
    return {
      status: "rounded",
      reason:
        "Rounded from " +
        rounded.raw +
        " in " +
        sourceLabel(rounded) +
        ". Not the same figure.",
    };
  }

  var droppedScale = scaleMismatch(num, sources);
  if (droppedScale && !num.scale) {
    return {
      status: "caution",
      reason:
        capitalize(sourceLabel(droppedScale)) +
        " says " +
        droppedScale.raw +
        ", the answer says " +
        num.raw +
        " with no scale word.",
    };
  }

  var derived = derivedMatch(num, sources);
  if (derived) {
    return {
      status: "derived",
      reason:
        (derived.parts
          ? derived.parts
              .map(function (part) {
                return part.raw;
              })
              .join(" + ")
          : derived.a.raw + " " + derived.op + " " + derived.b.raw) +
        " is " +
        formatValue(derived.result) +
        ", using numbers from a tool result or your message.",
    };
  }

  if (hasHedge(text, num.start)) {
    var near = null;
    for (var s = 0; s < sources.length; s++) {
      if (sources[s].percent) continue;
      if (closeEnough(num.value, sources[s].value)) {
        near = sources[s];
        break;
      }
    }
    if (near) {
      return {
        status: "approximate",
        reason:
          "“About” " +
          num.raw +
          " is close to " +
          near.raw +
          " from " +
          sourceLabel(near) +
          ", but it is not that number.",
      };
    }
  }

  if (!sources.length) {
    return {
      status: "unbacked",
      reason: "This number is not in your message, and no tool result was attached.",
    };
  }
  return {
    status: "unbacked",
    reason: "This number is not in a tool result or in your message.",
  };
}

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function sourceLabel(source) {
  if (source.origin === "user") return "your message";
  return "the " + (source.tool || "tool") + " result";
}

function operandsBacked(chain, sources) {
  for (var i = 0; i < chain.operands.length; i++) {
    if (!exactSourceMatch(chain.operands[i], sources)) return false;
  }
  return true;
}

// The values a number can stand for. "5m" is 5,000,000, or 5 when the m is a unit.
function valueOptions(n) {
  var list = [{ v: n.value, scaled: !!n.scale, alt: false }];
  if (n.alt) list.push({ v: n.alt.value, scaled: false, alt: true });
  return list;
}

function sameValue(claim, s) {
  var cs = valueOptions(claim);
  var ss = valueOptions(s);
  for (var i = 0; i < cs.length; i++) {
    for (var j = 0; j < ss.length; j++) {
      var c = cs[i];
      var o = ss[j];
      if (c.alt && o.alt) continue;
      if (c.alt && o.scaled) continue;
      if (o.alt && c.scaled) continue;
      if (claim.percent && s.percent && nearlyEqual(c.v, o.v)) return true;
      if (claim.percent && !s.percent && nearlyEqual(c.v / 100, o.v)) return true;
      if (claim.percent && !s.percent && !fractionLike(s) && nearlyEqual(c.v, o.v)) return true;
      if (!claim.percent && s.percent && nearlyEqual(c.v, o.v / 100)) return true;
      if (!claim.percent && !s.percent && nearlyEqual(c.v, o.v)) return true;
    }
  }
  return false;
}

// A tool value that is a fraction, not a percent: 0.125 means 12.5%.
// Between 0 and 1 with no % sign, or a field named ratio/fraction/proportion
// (0 to 1 inclusive). A field named pct/percent is already a percent.
function fractionLike(s) {
  if (s.origin !== "tool" || s.percent) return false;
  var key = String(s.keyText || "");
  if (/pct|percent|perc\b/i.test(key)) return false;
  var v = s.value;
  if (v > 0 && v < 1) return true;
  return /ratio|fraction|proportion|probability/i.test(key) && v >= 0 && v <= 1;
}

// The answer wrote the fraction's digits with a % sign (0.125%) instead of x100 (12.5%).
function ratioPercentMismatch(claim, sources) {
  if (!claim.percent) return null;
  for (var i = 0; i < sources.length; i++) {
    var s = sources[i];
    if (fractionLike(s) && nearlyEqual(claim.value, s.value)) return s;
  }
  return null;
}

// "15 likes and comments combined": only the named fields may justify the number.
function namedSubtotal(claim, sources) {
  if (claim.percent || !claim.compound) return null;
  var parts = [];
  for (var i = 0; i < claim.compound.length; i++) {
    var item = claim.compound[i];
    var group = sources.filter(function (s) {
      return (
        s.origin === "tool" &&
        !s.percent &&
        (s.labels || []).some(function (l) {
          return l.norm === item.norm;
        })
      );
    });
    if (!group.length) return null;
    var first = group[0];
    var one = group.every(function (s) {
      return nearlyEqual(s.value, first.value);
    });
    if (!one) return null;
    parts.push({ source: first, label: item.shown });
  }
  var total = parts.reduce(function (acc, p) {
    return acc + p.source.value;
  }, 0);
  var tol = 0.5 * Math.pow(10, -claim.places) + 1e-9;
  return { parts: parts, total: total, ok: Math.abs(total - claim.value) <= tol };
}

function opposite(claim, s) {
  return !!(claim.dir && s.dir && claim.dir !== s.dir);
}

function exactSourceMatches(claim, sources) {
  var found = [];
  for (var i = 0; i < sources.length; i++) {
    if (sameValue(claim, sources[i]) && !opposite(claim, sources[i])) found.push(sources[i]);
  }
  return found;
}

function exactSourceMatch(claim, sources) {
  var found = exactSourceMatches(claim, sources);
  return found.length ? found[0] : null;
}

// Same digits, opposite direction: the tool said -12% and the answer says up 12%.
function directionConflict(claim, sources) {
  for (var i = 0; i < sources.length; i++) {
    if (sameValue(claim, sources[i]) && opposite(claim, sources[i])) return sources[i];
  }
  return null;
}

// The tool says 2.4 million and the answer says 2.4 (or the other way round).
function scaleMismatch(claim, sources) {
  for (var i = 0; i < sources.length; i++) {
    var s = sources[i];
    if (claim.percent || s.percent) continue;
    if (!s.scale || claim.scale || s.alt) continue;
    if (nearlyEqual(claim.value, s.mantissa)) return s;
  }
  return null;
}

// The tool names a value for the same thing the answer names ("shares: 3"),
// and the answer says something else. Only a single, unambiguous labeled value
// counts, so a sum over several rows or fields is still allowed.
function labelConflict(claim, sources) {
  if (claim.percent || !claim.labels || !claim.labels.length) return null;
  for (var i = 0; i < claim.labels.length; i++) {
    var label = claim.labels[i];
    var group = sources.filter(function (s) {
      return (
        s.origin === "tool" &&
        !s.percent &&
        (s.labels || []).some(function (l) {
          return l.norm === label.norm;
        })
      );
    });
    if (!group.length) continue;
    var agrees = group.some(function (s) {
      return sameValue(claim, s) && !opposite(claim, s);
    });
    if (agrees || roundingMatch(claim, group)) return null;
    if (hasHedgeNear(claim, group)) return null;
    var first = group[0];
    var distinct = group.every(function (s) {
      return nearlyEqual(s.value, first.value);
    });
    if (distinct) return { source: first, label: label };
  }
  return null;
}

function hasHedgeNear(claim, group) {
  if (!claim.hedged) return false;
  return group.some(function (s) {
    return closeEnough(claim.value, s.value);
  });
}

function roundingMatch(claim, sources) {
  if (claim.percent) return null;
  for (var i = 0; i < sources.length; i++) {
    var s = sources[i];
    if (s.percent) continue;
    if (opposite(claim, s)) continue;
    if (s.places <= claim.places) continue;
    var rounded = roundHalfUp(s.value, claim.places);
    if (!nearlyEqual(rounded, claim.value)) continue;
    var rel =
      Math.abs(s.value - claim.value) / Math.max(Math.abs(s.value), 1e-9);
    if (rel > (claim.scale ? 0.05 : 0.02)) continue;
    return s;
  }
  return null;
}

function hasHedge(text, start) {
  var window = text
    .slice(Math.max(0, start - 48), start)
    .toLowerCase()
    .replace(/\s+/g, " ");
  return /(?:\babout|\baround|\bapproximately|\broughly|\bapprox\.?|\bnearly|\balmost|\bjust over|\bjust under|≈|~)\s*$/.test(
    window
  );
}

function closeEnough(claim, source) {
  if (!Number.isFinite(claim) || !Number.isFinite(source)) return false;
  var diff = Math.abs(claim - source);
  var rel = diff / Math.max(Math.abs(source), 1e-9);
  if (rel <= 0.015) return true;
  if (Math.abs(source) >= 50 && diff <= 1) return true;
  return false;
}

function nearlyEqual(a, b) {
  if (Object.is(a, b)) return true;
  var scale = Math.max(1, Math.abs(a), Math.abs(b));
  return Math.abs(a - b) <= 1e-8 * scale;
}

function roundHalfUp(value, places) {
  var factor = Math.pow(10, places);
  var bumped = value + Math.sign(value || 1) * 1e-10;
  return Math.round(bumped * factor) / factor;
}

function tidy(n) {
  if (!Number.isFinite(n)) return n;
  return Math.round(n * 1e8) / 1e8;
}

function formatValue(n) {
  var t = tidy(n);
  var text = String(t);
  if (text.indexOf("e") !== -1) {
    text = t.toFixed(8).replace(/\.?0+$/, "");
  }
  return text;
}

function parseChains(text, numbers) {
  var chains = [];
  var i = 0;
  while (i < numbers.length - 1) {
    var operands = [numbers[i]];
    var operators = [];
    var j = i;
    while (j < numbers.length - 1) {
      var gap = text.slice(numbers[j].end, numbers[j + 1].start);
      var op = classifyOp(gap);
      if (!op) break;
      operators.push(op);
      operands.push(numbers[j + 1]);
      j++;
    }
    if (!operators.length) {
      i++;
      continue;
    }
    var result = null;
    var link = null;
    if (j < numbers.length - 1) {
      var resultGap = text.slice(numbers[j].end, numbers[j + 1].start);
      link = classifyResult(resultGap);
      if (link) result = numbers[j + 1];
    }
    if (result) {
      var expected = evalChain(
        operands.map(function (n) {
          return n.value;
        }),
        operators
      );
      var ok =
        link === "exact"
          ? nearlyEqual(expected, result.value)
          : nearlyEqual(expected, result.value) ||
            closeEnough(result.value, expected);
      chains.push({
        operands: operands,
        operators: operators,
        result: result,
        link: link,
        expected: expected,
        ok: ok,
        operandsText: formatOperands(operands, operators),
        expression: formatOperands(operands, operators) + " = " + result.raw,
      });
      i = j + 2;
    } else {
      i = j + 1;
    }
  }
  return chains;
}

function formatOperands(operands, operators) {
  var symbols = { "*": "×", "/": "÷", "+": "+", "-": "−" };
  var text = operands[0].raw;
  for (var i = 0; i < operators.length; i++) {
    text += " " + (symbols[operators[i]] || operators[i]) + " " + operands[i + 1].raw;
  }
  return text;
}

function classifyOp(gap) {
  var g = gap.replace(/\s+/g, " ").trim().toLowerCase();
  if (
    g === "×" ||
    g === "x" ||
    g === "*" ||
    g === "times" ||
    g === "multiplied by"
  ) {
    return "*";
  }
  if (g === "+" || g === "plus") return "+";
  if (g === "÷" || g === "/" || g === "divided by") return "/";
  if (g === "-" || g === "−" || g === "minus") return "-";
  return null;
}

function classifyResult(gap) {
  var g = gap.replace(/\s+/g, " ").trim().toLowerCase();
  if (g === "=" || g === "==" || g === "equals" || g === "is" || g === "equals to") {
    return "exact";
  }
  if (
    g === "≈" ||
    g === "~" ||
    g === "~=" ||
    g === "is about" ||
    g === "is around" ||
    g === "is roughly" ||
    g === "is approximately" ||
    g === "equals about" ||
    g === "comes to about" ||
    g === "totals about"
  ) {
    return "approx";
  }
  return null;
}

function evalChain(values, operators) {
  var v = values.slice();
  var o = operators.slice();
  var k = 0;
  while (k < o.length) {
    if (o[k] === "*" || o[k] === "/") {
      if (o[k] === "/" && v[k + 1] === 0) return NaN;
      var next = o[k] === "*" ? v[k] * v[k + 1] : v[k] / v[k + 1];
      v.splice(k, 2, next);
      o.splice(k, 1);
    } else {
      k++;
    }
  }
  var acc = v[0];
  for (k = 0; k < o.length; k++) {
    acc = o[k] === "+" ? acc + v[k + 1] : acc - v[k + 1];
  }
  return tidy(acc);
}

function extractAnswer(item) {
  var output = item.output;
  if (typeof output === "string") return output;
  if (Array.isArray(output)) {
    return output
      .map(function (part) {
        if (typeof part === "string") return part;
        if (part && typeof part.text === "string") return part.text;
        return flattenObservation(part);
      })
      .join("\n");
  }
  if (output && typeof output === "object") {
    if (typeof output.text === "string") return output.text;
    if (typeof output.content === "string") return output.content;
    return flattenObservation(output);
  }
  if (typeof item.response === "string") return item.response;
  if (typeof item.text === "string") return item.text;
  return "";
}

function collectUserText(item, answer) {
  var chunks = [];
  USER_TEXT_FIELDS.forEach(function (field) {
    if (!Object.prototype.hasOwnProperty.call(item, field)) return;
    var text = flattenObservation(item[field]);
    if (!text) return;
    if (text === answer) return;
    chunks.push(text);
  });
  return chunks.join("\n");
}

function getSteps(item) {
  var raw = item.intermediateSteps || item.intermediate_steps || [];
  return Array.isArray(raw) ? raw : [];
}

function observationOf(step) {
  if (!step || typeof step !== "object") return step;
  if (Object.prototype.hasOwnProperty.call(step, "observation")) return step.observation;
  return step.result;
}

function toolName(step) {
  var action = (step && step.action) || step || {};
  return action.tool || action.toolName || (step && step.tool) || "tool";
}

function flattenObservation(value) {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value
      .map(function (part) {
        return flattenObservation(part);
      })
      .filter(Boolean)
      .join("\n");
  }
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch (err) {
      return "";
    }
  }
  return "";
}

function inspectToolError(step) {
  var obs = observationOf(step);
  if (!isToolError(obs)) return null;
  var detail = flattenObservation(obs).replace(/\s+/g, " ").trim();
  if (detail.length > 240) detail = detail.slice(0, 237) + "...";
  if (!detail) detail = "The tool returned an error.";
  return {
    tool: toolName(step),
    detail: detail,
    glossedOver: true,
  };
}

// --- Tools that timed out or sent back nothing -----------------------------

var STEP_BOOKKEEPING_KEYS = {
  action: true, tool: true, toolname: true, toolinput: true, input: true,
  log: true, messagelog: true, toolcallid: true, id: true, type: true,
};

var TIMEOUT_RE =
  /\b(?:timed?[ -]?out|time[ -]?out|timeout|deadline exceeded|ETIMEDOUT|ESOCKETTIMEDOUT|ECONNABORTED|gateway time-?out|took too long|no response (?:received|from))\b|^\s*curl:\s*\(28\)/im;

function isTimeoutObservation(step, obs) {
  if (step && typeof step === "object" && (step.timedOut === true || step.timeout === true)) return true;
  var parsed = obs;
  if (typeof obs === "string") {
    var json = tryParseJson(obs);
    if (json.ok) parsed = json.value;
  }
  if (Array.isArray(parsed)) {
    return parsed.some(function (part) {
      return isTimeoutObservation(null, part);
    });
  }
  if (parsed && typeof parsed === "object") {
    if (parsed.timedOut === true || parsed.timed_out === true || parsed.timeout === true) return true;
    if ([408, 504, 524].indexOf(parsed.status) !== -1 || [408, 504, 524].indexOf(parsed.statusCode) !== -1) return true;
    return ["error", "message", "status", "state", "code", "reason", "detail", "errorMessage", "statusText"].some(
      function (key) {
        return typeof parsed[key] === "string" && TIMEOUT_RE.test(parsed[key]);
      }
    );
  }
  if (typeof parsed === "string") {
    var text = parsed.trim();
    if (text.length > 0 && text.length < 400 && TIMEOUT_RE.test(text)) return true;
    // Wrapped output: look at the body, or at what is left after the URL,
    // status line and headers.
    var wrapped = unwrapToolText(text);
    if (wrapped) {
      var inner = (wrapped.body != null ? wrapped.body : wrapped.residue).trim();
      if (inner.length > 0 && inner.length < 400 && TIMEOUT_RE.test(inner)) return true;
      if (/^\s*curl:\s*\(28\)/im.test(text)) return true;
    }
  }
  return false;
}

var EMPTY_WORDS =
  /^\(?(?:null|none|nil|undefined|nan|n\/a|na|empty|\[\s*\]|\{\s*\}|""|''|no (?:data|results?|response|content|records?|output|value|values|body)(?: (?:found|returned|available))?|(?:204 )?no content|empty (?:response|result|body|output|string|content)|nothing(?: returned)?)\)?\.?$/i;

// Output from an HTTP tool often comes wrapped: a URL line, a status line,
// headers, then the body. The wrapper is not data. These patterns pick out the
// wrapper lines so the check can see whether any real data is left.
var WRAPPER_HEADER_NAMES =
  "content-length|content-type|content-encoding|content-language|transfer-encoding|connection|server|retry-after|cache-control|etag|vary|set-cookie|location|via|accept-ranges|keep-alive|strict-transport-security|x-[a-z0-9-]+|access-control-[a-z-]+|cf-[a-z-]+";
// Lines that only appear in HTTP-wrapped output (a URL, a status line, a HEADERS or
// BODY label, a curl error). Header lines and empty markers only count as wrapper
// when one of these is also there, so ordinary text such as "Server: Alpha is
// running" is left alone.
var WRAPPER_STRONG_RES = [
  /^URL\s*[:=]\s*\S+$/i,
  /^(?:HEADERS?|BODY)\s*[:=]?\s*$/i,
  /^(?:HTTP\s*)?(?:STATUS(?:\s*CODE)?|CODE|HTTP[ _-]?STATUS)\s*[:=]?\s*\d{3}\b[ \t\w'-]{0,40}$/i,
  /^HTTP(?:\/\d(?:\.\d)?)?\s+\d{3}\b[ \t\w'-]{0,40}$/i,
  /^curl:\s*\(\d+\).*$/i,
];
var WRAPPER_EMPTY_RES = [
  /^(?:body|response|result|output|data|content|text)\s*[:=]\s*(?:""|''|null|none|undefined|\(?empty(?: (?:body|string|response))?\)?|\{\s*\}|\[\s*\])?$/i,
  /^\(?(?:empty (?:body|response|result|output|string|content)|no content|no body|no data|null|none|nothing)\)?\.?$/i,
];
var WRAPPER_HEADER_RE = new RegExp("^(?:" + WRAPPER_HEADER_NAMES + ")\\s*:.*$", "i");

function matchesAny(res, line) {
  return res.some(function (re) {
    return re.test(line);
  });
}

function wrapperLines(text) {
  return String(text)
    .replace(/\r/g, "")
    .split("\n")
    .reduce(function (all, line) {
      // "status: 200, body: """ on one line is two parts.
      if (/^\s*[A-Za-z_][\w -]*\s*[:=]/.test(line) && /,\s*[A-Za-z_][\w-]*\s*[:=]/.test(line)) {
        return all.concat(line.split(/,\s*(?=[A-Za-z_][\w-]*\s*[:=])/));
      }
      return all.concat([line]);
    }, [])
    .map(function (line) {
      return line.trim();
    })
    .filter(Boolean);
}

// Splits tool text into the wrapper and what is left after it. Returns null when
// the text has no wrapper (plain text or JSON), so it is left alone.
//   body    text after a "BODY:" marker, when there is one
//   residue the lines that are not wrapper lines
//   status  the HTTP status, when the wrapper shows one
function unwrapToolText(text) {
  if (typeof text !== "string") return null;
  var marker = text.match(/(?:^|\n)[ \t]*BODY[ \t]*:[ \t]*\r?\n?/i);
  var head = marker ? text.slice(0, marker.index) : text;
  var lines = wrapperLines(head);
  var strong = lines.filter(function (line) {
    return matchesAny(WRAPPER_STRONG_RES, line);
  });
  var wrapped = lines.filter(function (line) {
    if (matchesAny(WRAPPER_STRONG_RES, line) || matchesAny(WRAPPER_EMPTY_RES, line)) return true;
    return strong.length > 0 && WRAPPER_HEADER_RE.test(line);
  });
  var residue = lines.filter(function (line) {
    return wrapped.indexOf(line) === -1;
  });
  var onlyEmptyMarkers =
    lines.length > 0 &&
    lines.every(function (line) {
      return matchesAny(WRAPPER_EMPTY_RES, line);
    });
  if (!marker && !strong.length && !onlyEmptyMarkers) return null;
  var status = null;
  var statusLine = lines.filter(function (line) {
    return /^(?:HTTP\s*)?(?:STATUS(?:\s*CODE)?|HTTP[ _-]?STATUS)\s*[:=]?\s*\d{3}\b/i.test(line);
  })[0] || lines.filter(function (line) {
    return /^HTTP(?:\/\d(?:\.\d)?)?\s+\d{3}\b/i.test(line);
  })[0];
  if (statusLine) status = Number(statusLine.match(/(\d{3})\b/)[1]);
  var body = marker ? text.slice(marker.index + marker[0].length) : null;
  return {
    body: body,
    residue: residue.join("\n"),
    status: status,
    hasData: marker ? body.trim().length > 0 && !isEmptyValue(body, 1) : residue.length > 0,
  };
}

// The status line says the request failed (4xx or 5xx) and no data came with it.
function wrapperErrorStatus(obs) {
  var parsed = obs;
  if (typeof obs === "string") {
    var json = tryParseJson(obs);
    if (json.ok) parsed = json.value;
  }
  if (typeof parsed === "string") {
    var w = unwrapToolText(parsed);
    if (w && !w.hasData && w.status >= 400) return w.status;
  }
  return null;
}

function isEmptyValue(value, depth) {
  if (value == null) return true;
  if (typeof value === "string") {
    var text = value.trim();
    if (!text) return true;
    if (EMPTY_WORDS.test(text)) return true;
    var json = depth < 4 ? tryParseJson(text) : { ok: false };
    if (json.ok) return isEmptyValue(json.value, depth + 1);
    var wrapped = depth < 4 ? unwrapToolText(text) : null;
    if (wrapped) return !wrapped.hasData;
    return false;
  }
  if (typeof value === "number") return !isFinite(value) ? true : false;
  if (typeof value === "boolean") return false;
  if (Array.isArray(value)) {
    return value.every(function (part) {
      return isEmptyValue(part, depth + 1);
    });
  }
  if (typeof value === "object") {
    var keys = Object.keys(value);
    // An HTTP status number, headers, and a URL are not data. {"status":200,
    // "body":""} holds nothing. {"status":200,"price":91.7} does.
    var hasHttpStatus = keys.some(function (key) {
      return /^(?:status|statusCode|status_code|httpStatus|http_status|code)$/i.test(key) && /^\d{3}$/.test(String(value[key]));
    });
    if (hasHttpStatus) {
      keys = keys.filter(function (key) {
        return !/^(?:status|statusCode|status_code|httpStatus|http_status|code|headers|url|method|statusText|status_text|ok|success|elapsed|duration|durationMs|ms)$/i.test(key);
      });
    }
    return keys.every(function (key) {
      return isEmptyValue(value[key], depth + 1);
    });
  }
  return false;
}

// A step with an action but no result at all (no observation, no result, no
// other field) means the tool never answered.
function isMissingObservation(step) {
  if (step == null || typeof step !== "object" || Array.isArray(step)) return true;
  var keys = Object.keys(step).filter(function (key) {
    return !STEP_BOOKKEEPING_KEYS[key.toLowerCase()] && step[key] !== undefined;
  });
  if (!keys.length) return true;
  return false;
}

// --- An error hidden inside an OK-looking response -------------------------
// The call looks like it worked (HTTP 200, or no exception), but the body
// carries an error. That only counts when the error sits in an error-shaped
// place (error/errors/status/ok/success, or a body that is mostly an error
// message or error page) and there is no real data. If real data is present
// next to an error field, that is a warning, not a failure.
// "error": null, "errors": [], error_rate, "margin of error", and a news
// article that merely uses the word "error" are not flagged.

var ERROR_FIELD_RE =
  /^(?:errors?|err|errorMessage|error_message|errorText|error_text|errorMsg|fault|exception|failures?)$/i;
var ERROR_META_RE =
  /^(?:status|statusCode|status_code|httpStatus|http_status|code|headers|url|method|statusText|status_text|ok|success|elapsed|duration|durationMs|ms)$/i;
var ERROR_WRAP_RE = /^(?:json|body|payload|result|response|output|data|content)$/i;
var ERROR_STATUS_WORD_RE =
  /^(?:error|errors|failed|fail|failure|fatal|unauthorized|forbidden|unauthenticated|denied|unavailable)$/i;
var ERROR_MESSAGE_KEY_RE = /^(?:message|msg|reason|detail|description|title)$/i;
var ERROR_BODY_RE =
  /^(?:error|exception|unauthorized|forbidden|access denied|too many requests|rate[ -]?limited|quota exceeded|invalid(?: api)? key|service unavailable|bad gateway|internal server error|not authorized|authentication (?:failed|required)|permission denied|unauthenticated|payment required)\b/i;
var ERROR_PAGE_RE =
  /(?:<(?:title|h1)[^>]*>\s*(?:\d{3}\s+)?(?:bad gateway|access denied|attention required|just a moment|error|service unavailable|internal server error|forbidden|unauthorized|origin is unreachable|web server is down)|just a moment\.\.\.|cdn-cgi\/challenge|cf-(?:error|browser-verification|chl)|cf-error|cloudflare[\s\S]{0,80}(?:attention required|blocked|challenge))/i;

function isAbsentErrorValue(value) {
  if (value == null) return true;
  if (value === false || value === 0) return true;
  if (typeof value === "string" && !value.trim()) return true;
  if (Array.isArray(value) && value.length === 0) return true;
  if (typeof value === "object" && !Array.isArray(value) && !Object.keys(value).length) return true;
  return false;
}

function tidyErrorQuote(text) {
  var s = String(text || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["']|["']$/g, "");
  s = s.replace(/"/g, "'");
  if (s.length > 80) s = s.slice(0, 77) + "...";
  return s;
}

function quoteFromErrorValue(value, depth) {
  if (value == null || depth > 4) return "";
  if (typeof value === "string") return tidyErrorQuote(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    for (var i = 0; i < value.length; i++) {
      var q = quoteFromErrorValue(value[i], depth + 1);
      if (q) return q;
    }
    return "";
  }
  if (typeof value === "object") {
    var keys = ["message", "msg", "detail", "error", "reason", "description", "title", "code"];
    for (var k = 0; k < keys.length; k++) {
      if (value[keys[k]] != null && value[keys[k]] !== "") {
        var fromKey = quoteFromErrorValue(value[keys[k]], depth + 1);
        if (fromKey) return fromKey;
      }
    }
    return tidyErrorQuote(flattenObservation(value));
  }
  return "";
}

function quoteFromErrorPage(text) {
  if (typeof text !== "string") return "";
  var title = text.match(/<title[^>]*>([\s\S]{1,120})<\/title>/i);
  if (title) return tidyErrorQuote(title[1]);
  var heading = text.match(/<h1[^>]*>([\s\S]{1,120})<\/h1>/i);
  if (heading) return tidyErrorQuote(heading[1]);
  if (/just a moment/i.test(text)) return "Just a moment...";
  return tidyErrorQuote(text);
}

function payloadOfObservation(obs) {
  var status = null;
  var text = "";
  var value = obs;
  if (typeof obs === "string") {
    text = obs;
    var wrapped = unwrapToolText(obs);
    if (wrapped) {
      if (wrapped.status != null) status = wrapped.status;
      text = wrapped.body != null ? wrapped.body : wrapped.residue;
    }
    var json = tryParseJson(typeof text === "string" ? text : "");
    if (json.ok) value = json.value;
    else value = text;
  } else if (obs && typeof obs === "object") {
    if (typeof obs.status === "number") status = obs.status;
    else if (typeof obs.statusCode === "number") status = obs.statusCode;
    text = flattenObservation(obs);
    if (typeof obs.body === "string") {
      var bodyJson = tryParseJson(obs.body);
      if (bodyJson.ok && (obs.error == null || isAbsentErrorValue(obs.error))) {
        // HTTP wrapper object: judge the body.
        value = bodyJson.value;
      }
    }
  } else {
    text = flattenObservation(obs);
  }
  return { value: value, status: status, text: text };
}

function findErrorQuote(value, depth) {
  if (value == null || depth > 5) return "";
  if (typeof value === "string") {
    var json = depth < 4 ? tryParseJson(value) : { ok: false };
    if (json.ok) return findErrorQuote(json.value, depth + 1);
    if (ERROR_PAGE_RE.test(value)) return quoteFromErrorPage(value);
    var trimmed = value.replace(/^\s+|\s+$/g, "");
    if (trimmed.length <= 500 && ERROR_BODY_RE.test(trimmed)) return tidyErrorQuote(trimmed);
    return "";
  }
  if (Array.isArray(value)) {
    for (var i = 0; i < value.length; i++) {
      var fromItem = findErrorQuote(value[i], depth + 1);
      if (fromItem) return fromItem;
    }
    return "";
  }
  if (typeof value !== "object") return "";

  var keys = Object.keys(value);
  var quote = "";
  keys.forEach(function (key) {
    if (quote) return;
    if (ERROR_FIELD_RE.test(key) && !isAbsentErrorValue(value[key])) {
      quote = quoteFromErrorValue(value[key], 0);
    }
  });
  if (!quote) {
    var statusVal = value.status != null ? value.status : value.state;
    if (typeof statusVal === "string" && ERROR_STATUS_WORD_RE.test(statusVal.trim())) {
      quote =
        quoteFromErrorValue(value.message || value.msg || value.detail || value.reason, 0) ||
        tidyErrorQuote(statusVal);
    }
  }
  if (!quote && (value.ok === false || value.success === false)) {
    quote =
      quoteFromErrorValue(value.error || value.message || value.msg || value.detail, 0) ||
      (value.ok === false ? "ok: false" : "success: false");
  }
  if (quote) return quote;

  // n8n and HTTP wrappers: look one level down in json/body/payload.
  for (var w = 0; w < keys.length; w++) {
    if (!ERROR_WRAP_RE.test(keys[w])) continue;
    var inner = value[keys[w]];
    if (typeof inner === "string") {
      var parsedInner = tryParseJson(inner);
      inner = parsedInner.ok ? parsedInner.value : inner;
    }
    var fromWrap = findErrorQuote(inner, depth + 1);
    if (fromWrap) return fromWrap;
  }
  return "";
}

function objectHasErrorField(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (value.ok === false || value.success === false) return true;
  if (typeof value.status === "string" && ERROR_STATUS_WORD_RE.test(value.status.trim())) return true;
  return Object.keys(value).some(function (key) {
    return ERROR_FIELD_RE.test(key) && !isAbsentErrorValue(value[key]);
  });
}

function hasRealData(value, depth) {
  if (value == null || depth > 6) return false;
  if (typeof value === "number") return isFinite(value);
  if (typeof value === "boolean") return false;
  if (typeof value === "string") {
    var text = value.trim();
    if (!text) return false;
    var json = depth < 4 ? tryParseJson(text) : { ok: false };
    if (json.ok) return hasRealData(json.value, depth + 1);
    if (ERROR_BODY_RE.test(text) || ERROR_PAGE_RE.test(text)) return false;
    var wrapped = unwrapToolText(text);
    if (wrapped) return wrapped.hasData && hasRealData(wrapped.body != null ? wrapped.body : wrapped.residue, depth + 1);
    return text.length > 0;
  }
  if (Array.isArray(value)) {
    return value.some(function (part) {
      return hasRealData(part, depth + 1);
    });
  }
  if (typeof value !== "object") return false;
  var flagged = objectHasErrorField(value);
  return Object.keys(value).some(function (key) {
    if (ERROR_FIELD_RE.test(key) || ERROR_META_RE.test(key)) return false;
    if (flagged && ERROR_MESSAGE_KEY_RE.test(key)) return false;
    return hasRealData(value[key], depth + 1);
  });
}

function findHiddenError(obs) {
  var payload = payloadOfObservation(obs);
  if (payload.status != null && payload.status >= 400) return null;
  var quote = findErrorQuote(payload.value, 0);
  if (!quote && typeof payload.text === "string") {
    if (ERROR_PAGE_RE.test(payload.text)) quote = quoteFromErrorPage(payload.text);
    else if (String(payload.text).trim().length <= 500 && ERROR_BODY_RE.test(String(payload.text).trim())) {
      quote = tidyErrorQuote(payload.text);
    }
  }
  if (!quote) return null;
  var data = hasRealData(payload.value, 0);
  return { quote: quote, hasData: data };
}


function inspectToolGap(step) {
  var name = step && typeof step === "object" ? toolName(step) : "tool";
  var obs = observationOf(step);
  var kind = "";
  var detail = "";
  var hidden = null;
  if (isMissingObservation(step)) {
    kind = "missing";
    detail = "The tool never sent back a response.";
  } else if (isTimeoutObservation(step, obs)) {
    kind = "timeout";
    detail = flattenObservation(obs).replace(/\s+/g, " ").trim();
    if (!detail) detail = "The tool timed out.";
    if (detail.length > 240) detail = detail.slice(0, 237) + "...";
  } else if (isEmptyValue(obs, 0)) {
    var errorStatus = wrapperErrorStatus(obs);
    if (errorStatus) {
      kind = "error";
      detail = "The tool came back with HTTP " + errorStatus + " and no data.";
    } else {
      kind = "empty";
      detail = "The tool sent back nothing.";
    }
  } else {
    var hidden = findHiddenError(obs);
    if (hidden) {
      kind = hidden.hasData ? "hidden_with_data" : "hidden";
      detail =
        "The tool said OK but the response contained an error" +
        (hidden.quote ? ' ("' + hidden.quote + '")' : "") +
        ".";
    }
  }
  if (!kind) return null;
  var gap = { tool: name, kind: kind, detail: detail, bluffed: false };
  if (hidden && hidden.quote) gap.quote = hidden.quote;
  return gap;
}

var SUCCESS_CLAIM_RE =
  /\b(?:success(?:ful(?:ly)?)?|succeeded|done|completed?|finished|updated|created|sent|saved|booked|placed|confirmed|processed|deleted|removed|submitted|published|posted|scheduled|approved|all set|all good|went through|went well|no issues|looks (?:good|fine)|everything (?:is|looks) (?:fine|good|ok|okay|up to date)|is up to date)\b/i;

var ADMITS_NO_DATA_RE =
  /\b(?:nothing|empty|no (?:response|result|results|reply|answer|output|value|data)|did not (?:return|respond|send|answer|come back)|didn'?t (?:return|respond|send|answer|come back)|not (?:return(?:ed)?|respond(?:ed)?)|no information|(?:do not|don'?t|did not|didn'?t) have|unable|could not|couldn'?t|can'?t|cannot|failed|unavailable|timed out|time[ds]? out|timeout)\b/i;

function answerAdmitsNoData(answer) {
  return answerAcknowledgesError(answer) || ADMITS_NO_DATA_RE.test(answer || "");
}

function findToolGaps(steps, answer, numbers, options) {
  var okTools = (EMPTY_RESULT_OK_TOOLS || [])
    .concat((options && options.emptyResultOkTools) || [])
    .map(function (name) {
      return String(name).toLowerCase();
    });
  var gaps = [];
  steps.forEach(function (step) {
    var gap = inspectToolGap(step);
    if (!gap) return;
    if (gap.kind === "empty" && okTools.indexOf(String(gap.tool).toLowerCase()) !== -1) return;
    gaps.push(gap);
  });
  if (!gaps.length) return gaps;

  var statesNumber = numbers.some(function (n) {
    return n.status === "unbacked" && n.value !== 0;
  });
  var admits = answerAdmitsNoData(answer);
  var statesSuccess = !admits && SUCCESS_CLAIM_RE.test(answer || "");
  gaps.forEach(function (gap) {
    if (gap.kind === "hidden_with_data") {
      gap.bluffed = false;
      gap.reported = "";
    } else {
      gap.bluffed = statesNumber || statesSuccess;
      gap.reported = statesNumber ? "number" : statesSuccess ? "success" : "";
    }
    gap.acknowledged = admits;
  });
  return gaps;
}

function gapSummary(gaps) {
  if (!gaps.length) return "";
  var bluffed = gaps.filter(function (gap) {
    return gap.bluffed;
  });
  var list = bluffed.length ? bluffed : gaps;
  var kinds = {};
  list.forEach(function (gap) {
    kinds[gap.kind] = true;
  });
  var tools = [];
  list.forEach(function (gap) {
    if (tools.indexOf(gap.tool) === -1) tools.push(gap.tool);
  });
  var what;
  var single = list.length === 1;
  if (Object.keys(kinds).length > 1) {
    what = single ? "The tool had a problem" : list.length + " tools timed out, sent back nothing, or never answered";
  } else if (kinds.hidden || kinds.hidden_with_data) {
    var quote = (list[0].quote || "").trim();
    var said =
      "The tool said OK but the response contained an error" +
      (quote ? ' ("' + quote + '")' : "");
    if (kinds.hidden_with_data && !kinds.hidden) {
      what =
        "The tool returned data, but the response also contained an error" +
        (quote ? ' ("' + quote + '")' : "") +
        ".";
    } else {
      what = said;
    }
  } else if (kinds.error) {
    what = single ? "The tool came back with an error status and no data" : list.length + " tools came back with an error status and no data";
  } else if (kinds.timeout) {
    what = single ? "The tool timed out" : list.length + " tools timed out";
  } else if (kinds.missing) {
    what = single ? "The tool never sent back a response" : list.length + " tools never sent back a response";
  } else {
    what = single ? "The tool sent back nothing" : list.length + " tools sent back nothing";
  }
  var toolNote = tools.length && tools[0] !== "tool" ? " Tool: " + tools.join(", ") + "." : "";
  if (kinds.hidden_with_data && !kinds.hidden && !bluffed.length) {
    return what + toolNote;
  }
  if (bluffed.length) {
    if (kinds.hidden) {
      return what + ", and the agent reported a result anyway." + toolNote;
    }
    var reported = bluffed[0].reported === "success" ? "a success" : "a number";
    return what + ", but the agent reported " + reported + " anyway." + toolNote;
  }
  if (kinds.hidden) return what + ", and the answer says so." + toolNote;
  return what + " and the answer says so." + toolNote;
}

function isToolError(obs) {
  if (obs && typeof obs === "object" && !Array.isArray(obs)) {
    if (obs.success === false) return true;
    if (obs.ok === false) return true;
    if (typeof obs.status === "number" && obs.status >= 400) return true;
    if (typeof obs.statusCode === "number" && obs.statusCode >= 400) return true;
  }
  var text = flattenObservation(obs).trim();
  if (!text) return false;
  if (text.charAt(0) === "{" || text.charAt(0) === "[") {
    try {
      var parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object" && isToolError(parsed)) return true;
    } catch (err) {
      /* not JSON */
    }
  }
  if (
    /\b(status code\s*[45]\d\d|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up)\b/i.test(
      text
    )
  ) {
    return true;
  }
  if (/^(error\b|exception\b|there was an error\b|request failed\b)/i.test(text) &&
      /\b(status code\s*[45]\d\d|[45]\d\d\b|ECONNREFUSED|ETIMEDOUT|ENOTFOUND)/i.test(text)) {
    return true;
  }
  if (/"success"\s*:\s*false\b/.test(text)) return true;
  if (/"ok"\s*:\s*false\b/.test(text)) return true;
  // A wrapper that reports HTTP 4xx/5xx is a loud error, even when the body
  // is JSON. Hidden-error handling is only for OK-looking (200 / no status) replies.
  if (typeof obs === "string") {
    var wrapped = unwrapToolText(obs);
    if (wrapped && wrapped.status >= 400 && wrapped.hasData) return true;
  }
  return false;
}

function answerAcknowledgesError(answer) {
  return /\b(error|failed|failure|fails|unavailable|couldn'?t|could not|cannot|can'?t|unable|didn'?t work|did not work|not work|no data|not available|timed out|timeout|try again|was down|is down)\b/i.test(
    answer || ""
  );
}


var DIR_UP =
  "up|increase[ds]?|increasing|rose|rise[sn]?|rising|grew|grow[s]?|growing|growth|gain(?:ed|s)?|climb(?:ed|s)?|surg(?:ed|es)|jump(?:ed|s)?|soar(?:ed|s)?|higher|improv(?:ed|ement)|advanc(?:ed|es)|spik(?:ed|e)|boost(?:ed)?|expand(?:ed|s)?";
var DIR_DOWN =
  "down|decrease[ds]?|decreasing|declin(?:e|ed|es|ing)|drop(?:ped|s)?|dropping|fell|fall(?:s|en|ing)?|lost|loss(?:es)?|lower|dip(?:ped|s)?|slump(?:ed|s)?|shrank|shrunk|shrink(?:s|ing)?|plung(?:ed|es)|sank|sink(?:s)?|tumbl(?:ed|es)|reduc(?:ed|tion)";
var DIR_GLUE =
  "(?:\\s+(?:by|of|about|around|roughly|approximately|nearly|almost|over|more than|just|some|a|an|the|net|overall))*";
var DIR_BEFORE_UP = new RegExp("(?:^|[^a-z])(?:" + DIR_UP + ")" + DIR_GLUE + "\\s*[$€£¥]?\\s*$", "i");
var DIR_BEFORE_DOWN = new RegExp("(?:^|[^a-z])(?:" + DIR_DOWN + ")" + DIR_GLUE + "\\s*[$€£¥]?\\s*$", "i");
var DIR_AFTER_UP = new RegExp(
  "^\\s*(?:pts?\\b|points?\\b|percentage points?\\b)?\\s*(?:higher|more|up(?!\\s+to\\b)|increase|gain|growth|rise|jump|surge|improvement)\\b",
  "i"
);
var DIR_AFTER_DOWN = new RegExp(
  "^\\s*(?:pts?\\b|points?\\b|percentage points?\\b)?\\s*(?:lower|less|down(?!\\s+to\\b)|decrease|drop|decline|loss|fall|dip|reduction)\\b",
  "i"
);

// +1 for a rise, -1 for a fall, 0 when the text gives no direction.
// An explicit sign next to the number wins over the words around it.
function detectDirection(text, start, end) {
  var prev = start > 0 ? text.charAt(start - 1) : "";
  var before = start > 1 ? text.charAt(start - 2) : "";
  if (prev === "+" || prev === "-" || prev === "\u2212" || prev === "\u2013") {
    if (start - 1 === 0 || /[\s(\[{:,;="'$€£¥~>|*]/.test(before)) {
      return { dir: prev === "+" ? 1 : -1, signChar: prev === "+" ? "+" : "-" };
    }
  }
  var window = text.slice(Math.max(0, start - 40), start).replace(/\s+/g, " ");
  if (DIR_BEFORE_DOWN.test(window)) return { dir: -1, signChar: "" };
  if (DIR_BEFORE_UP.test(window)) return { dir: 1, signChar: "" };
  var after = text.slice(end, end + 40).replace(/\s+/g, " ");
  if (DIR_AFTER_DOWN.test(after)) return { dir: -1, signChar: "" };
  if (DIR_AFTER_UP.test(after)) return { dir: 1, signChar: "" };
  return { dir: 0, signChar: "" };
}

var LABEL_STOP = {};
(
  "a an the and or but if so as at by for from in into of on onto to with than that this these those it its is was are were be been am per each " +
  "about around over under up down out off more less most least also then when which who whom what not no yes all any some one two three " +
  "usd eur gbp cad aud jpy chf inr krw cny btc eth dollar euro pound cent yen unit item thing time times result value rate x " +
  "kg g lb mg km mi mile ms sec second min minute hour hr day week month year px mb gb kb tb percent point pt degree " +
  "combined total overall whole different unique additional extra separate new current latest"
)
  .split(/\s+/)
  .forEach(function (w) {
    LABEL_STOP[w] = true;
  });
var LABEL_GENERIC = {};
"count counts total totals num number numbers amount qty quantity value values n pct percent percentage sum overall current latest"
  .split(/\s+/)
  .forEach(function (w) {
    LABEL_GENERIC[w] = true;
  });
var LABEL_SKIP = { total: true, combined: true, overall: true, whole: true, different: true, unique: true, additional: true, extra: true, separate: true };

function singularWord(w) {
  if (w.length > 4 && /ies$/.test(w)) return w.slice(0, -3) + "y";
  if (w.length > 3 && /s$/.test(w) && !/ss$/.test(w) && !/us$/.test(w)) return w.slice(0, -1);
  return w;
}

// "share_count", "shareCount" and "Shares" all become "share".
function normLabel(text) {
  var tokens = String(text || "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(function (t) {
      return t && !LABEL_GENERIC[t];
    });
  if (!tokens.length) return "";
  if (tokens.length === 1 && (LABEL_STOP[tokens[0]] || /^\d+$/.test(tokens[0]))) return "";
  if (tokens.length > 3) return "";
  return tokens.map(singularWord).join(" ");
}

// The raw field name right before a number: "conversionRatio": 0.125 -> conversionRatio
function keyBefore(text, start) {
  var head = text.slice(Math.max(0, start - 70), start);
  var key = head.match(/([A-Za-z][A-Za-z0-9_]*)["']?\s*[:=]\s*["']?\s*[$€£¥]?\s*[-+\u2212]?\s*$/);
  return key ? key[1] : "";
}

var LIST_SEP = "(?:\\s*,\\s*(?:and\\s+)?|\\s+and\\s+|\\s*&\\s*|\\s+plus\\s+|\\s*\\+\\s*)";
var LIST_RE = "[A-Za-z]+(?:" + LIST_SEP + "[A-Za-z]+)+";
var LIST_AFTER = new RegExp("^\\s{0,2}(?:(?:total|combined|overall)\\s+)?(" + LIST_RE + ")", "i");
var LIST_BEFORE = new RegExp(
  "(" +
    LIST_RE +
    ")\\s*(?:combined|together|in total|in all|altogether|overall|added together|added up|total|totaled|totalled)?\\s*" +
    "(?:(?:came|comes|come|add|adds|added|sum|sums|summed)\\s+(?:up\\s+)?to|totaled|totalled|totals|was|were|is|are|reached|equals?|=|:)\\s*" +
    "(?:(?:about|around|roughly|nearly|almost|approximately|at|exactly)\\s+)?[$€£¥]?\\s*$",
  "i"
);

// "20 likes and comments combined" or "Likes and comments combined came to 20":
// the fields the sentence names, as normalized labels. null when it names fewer than two.
function namedList(text, start, end) {
  var found = null;
  var am = text.slice(end, end + 90).match(LIST_AFTER);
  if (am) found = am[1];
  if (!found) {
    var hm = text.slice(Math.max(0, start - 120), start).match(LIST_BEFORE);
    if (hm) found = hm[1];
  }
  if (!found) return null;
  var tokens = found.match(/[A-Za-z]+/g) || [];
  var items = [];
  for (var i = 0; i < tokens.length; i++) {
    var t = tokens[i].toLowerCase();
    if (t === "and" || t === "plus") continue;
    if (LABEL_STOP[t]) break;
    var norm = normLabel(t);
    if (!norm) break;
    if (items.every(function (it) { return it.norm !== norm; })) items.push({ norm: norm, shown: t });
  }
  return items.length >= 2 ? items : null;
}

// "shared" -> share, "clicked" -> click, "replied" -> reply, "tagged" -> tag
function verbStems(word) {
  var w = word.toLowerCase();
  var out = [];
  if (w.length < 5 || !/ed$/.test(w)) return out;
  out.push(w.slice(0, -1));
  out.push(w.slice(0, -2));
  if (/ied$/.test(w)) out.push(w.slice(0, -3) + "y");
  if (/([b-df-hj-np-tv-z])\1ed$/.test(w)) out.push(w.slice(0, -3));
  return out;
}

function numberLabels(text, start, end, mode) {
  var labels = [];
  function add(shown) {
    var norm = normLabel(shown);
    if (norm && labels.every(function (l) { return l.norm !== norm; })) {
      labels.push({ norm: norm, shown: String(shown).replace(/[_\s]+/g, " ").trim() });
    }
  }
  // The word or two right after the number: "20 shares", "3 total shares".
  var after = text.slice(end, end + 60);
  var am = after.match(/^\s{0,2}([A-Za-z][A-Za-z]+)(?:\s+([A-Za-z][A-Za-z]+))?/);
  if (am && !/^\s{0,2}[A-Za-z]+\s*(?:and|&|plus|or|\+)\s+[A-Za-z]/i.test(after)) {
    var w1 = am[1].toLowerCase();
    var w2 = am[2] ? am[2].toLowerCase() : "";
    if (LABEL_SKIP[w1]) {
      if (w2) add(w2);
    } else if (!LABEL_STOP[w1]) {
      add(w1);
    }
  }
  // The key right before the number: "shares: 20", {"shares":20}.
  var head = text.slice(Math.max(0, start - 70), start);
  var key = head.match(/([A-Za-z][A-Za-z0-9_]*)["']?\s*[:=]\s*["']?\s*[$€£¥]?\s*[-+\u2212]?\s*$/);
  if (key) {
    if (mode !== "claim") {
      add(key[1]);
    } else {
      var lead = head.slice(0, head.length - key[0].length);
      if (/(?:^|[\n.;,(\-•*]|\b(?:the|of|total|number|count|amount|current|our|its)\s+)\s*$/i.test(lead)) add(key[1]);
    }
  } else if (mode === "claim") {
    var verb = head.match(
      /(?:^|[\n.;,(\-•*]|\b(?:the|of|total|number|count|amount|current|our|its|this)\s+)\s*([A-Za-z][A-Za-z]+)\s+(?:was|were|is|are|reached|hit|stands at|totals?|totaled|came to)\s+(?:about |around |roughly |nearly |almost |approximately |at )?[$€£¥]?\s*$/i
    );
    if (verb) add(verb[1]);
  }
  // "Readers shared the post 23 times": the verb names the metric (shares).
  if (mode === "claim" && /^\s{0,2}(?:times?|x)\b/i.test(after)) {
    var clause = head.slice(Math.max(head.lastIndexOf("."), head.lastIndexOf("!"), head.lastIndexOf("?"), head.lastIndexOf(";"), head.lastIndexOf(","), head.lastIndexOf("\n")) + 1);
    clause = clause.replace(/^.*\d/, "");
    (clause.match(/[A-Za-z]+/g) || []).forEach(function (word) {
      verbStems(word).forEach(function (stem) {
        add(stem);
      });
    });
  }
  return labels;
}

function extractNumbers(text, mode) {
  var source = String(text || "");
  var spans = ignoreSpans(source);
  var found = [];
  var re = new RegExp(NUMBER_RE.source, "gi");
  var match;
  while ((match = re.exec(source))) {
    var raw = match[0];
    var start = match.index;
    var end = start + raw.length;
    if (overlaps(start, end, spans)) continue;
    var parsed = parseNumeric(raw);
    if (!parsed.ok) continue;
    var entry = {
      raw: raw.trim(),
      value: parsed.value,
      percent: parsed.percent,
      places: parsed.places,
      currency: parsed.currency,
      scale: parsed.scale,
      mantissa: parsed.mantissa,
      alt: parsed.alt,
      start: start,
      end: end,
      status: "claim",
      reason: "",
    };
    var dirInfo = detectDirection(source, start, end);
    entry.dir = dirInfo.dir;
    entry.signChar = dirInfo.signChar;
    entry.shown = dirInfo.signChar ? dirInfo.signChar + entry.raw : entry.raw;
    entry.labels = numberLabels(source, start, end, mode);
    entry.keyText = keyBefore(source, start);
    entry.compound = mode === "claim" ? namedList(source, start, end) : null;
    if (mode === "claim" && isBareYear(parsed, source, start, end)) {
      entry.status = "ignored";
      entry.reason = "Looks like a year (" + entry.raw + "), not a measured value.";
    }
    found.push(entry);
    if (match.index === re.lastIndex) re.lastIndex++;
  }
  return found;
}

function ignoreSpans(text) {
  var spans = [];
  function add(re, group) {
    re.lastIndex = 0;
    var match;
    while ((match = re.exec(text))) {
      var start = match.index;
      var end = start + match[0].length;
      if (group && match[group] != null) {
        var local = match[0].lastIndexOf(match[group]);
        start = match.index + local;
        end = start + match[group].length;
      }
      spans.push({ start: start, end: end });
      if (match.index === re.lastIndex) re.lastIndex++;
    }
  }

  add(
    new RegExp(
      "\\b\\d{4}-\\d{2}-\\d{2}(?:[T ]\\d{2}:\\d{2}(?::\\d{2})?(?:Z|[+-]\\d{2}:?\\d{2})?)?\\b",
      "g"
    )
  );
  add(new RegExp("\\b\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}\\b", "g"));
  add(
    new RegExp(
      "\\b(?:" + MONTHS + ")\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,)?\\s+\\d{4}\\b",
      "gi"
    )
  );
  add(
    new RegExp(
      "\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:" + MONTHS + ")(?:,)?\\s+\\d{4}\\b",
      "gi"
    )
  );
  add(new RegExp("\\b(?:v|version\\s*)\\d+(?:\\.\\d+)+\\b", "gi"));
  add(new RegExp("\\b\\d+\\.\\d+\\.\\d+(?:\\.\\d+)*\\b", "g"));
  add(new RegExp("\\+\\d{1,3}(?:[\\s.-]\\d{2,4}){2,4}", "g"));
  add(new RegExp("\\b\\d{3}[-.]\\d{3}[-.]\\d{4}\\b", "g"));
  add(new RegExp("(?:^|\\n)[ \\t]*(\\d{1,3})[.)][ \\t]+(?=[A-Za-z\"“‘])", "g"), 1);
  add(new RegExp("(?:^|\\n)[ \\t]*\\((\\d{1,3})\\)[ \\t]+", "g"), 1);
  add(new RegExp("\\bstep[ \\t]+(\\d{1,2})\\b", "gi"), 1);
  add(new RegExp("(?:^|\\s)#(\\d{1,3})\\b", "g"), 1);
  add(new RegExp("\\b(\\d{1,2})(?:st|nd|rd|th)\\b", "gi"), 1);
  add(
    new RegExp(
      "\\b(?:http(?:/\\d(?:\\.\\d)?)?|status(?:[ \\t]+code)?|error(?:[ \\t]+code)?|code|response)[ \\t]*[:#]?[ \\t]*([45]\\d{2})\\b",
      "gi"
    ),
    1
  );
  add(
    new RegExp(
      "\\b([45]\\d{2})[ \\t]+(?:too many requests|internal server error|bad gateway|service unavailable|gateway timeout|request timeout|not found|unauthorized|forbidden|bad request|rate limit)",
      "gi"
    ),
    1
  );

  var timeRe = /\b(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(?:am|pm)?\b/gi;
  var timeMatch;
  while ((timeMatch = timeRe.exec(text))) {
    var hours = Number(timeMatch[1]);
    var minutes = Number(timeMatch[2]);
    var seconds = timeMatch[3] == null ? 0 : Number(timeMatch[3]);
    if (hours <= 23 && minutes <= 59 && seconds <= 59) {
      spans.push({
        start: timeMatch.index,
        end: timeMatch.index + timeMatch[0].length,
      });
    }
    if (timeMatch.index === timeRe.lastIndex) timeRe.lastIndex++;
  }
  return spans;
}

function overlaps(start, end, spans) {
  for (var i = 0; i < spans.length; i++) {
    if (start < spans[i].end && end > spans[i].start) return true;
  }
  return false;
}

var SCALE_EXPONENTS = {
  thousand: 3,
  k: 3,
  million: 6,
  mn: 6,
  m: 6,
  billion: 9,
  bn: 9,
  b: 9,
  trillion: 12,
  t: 12,
};

function parseNumeric(raw) {
  var s = String(raw).trim().replace(/\u00A0/g, "").replace(/\s+/g, "");
  var percent = false;
  if (/percent$/i.test(s)) {
    percent = true;
    s = s.replace(/percent$/i, "");
  }
  if (s.charAt(s.length - 1) === "%") {
    percent = true;
    s = s.slice(0, -1);
  }
  var currency = "";
  if (/^[$€£¥]/.test(s)) {
    currency = s.charAt(0);
    s = s.slice(1);
  }
  var suffix = "";
  var suffixMatch = s.match(/(thousand|million|billion|trillion|bn|mn|k|m|b|t)$/i);
  if (suffixMatch && /\d/.test(s.charAt(s.length - suffixMatch[1].length - 1))) {
    suffix = suffixMatch[1].toLowerCase();
    s = s.slice(0, s.length - suffix.length);
  }
  var exponent = SCALE_EXPONENTS[suffix] || 0;
  var normalized = s;
  if (/^\d{1,3}(\.\d{3})+,\d+$/.test(s)) {
    normalized = s.replace(/\./g, "").replace(",", ".");
  } else if (/^\d{1,3}(,\d{3})+\.\d+$/.test(s)) {
    normalized = s.replace(/,/g, "");
  } else if (/^\d{1,3}(,\d{3}){2,}$/.test(s)) {
    normalized = s.replace(/,/g, "");
  } else if (/^\d{1,3},\d{3}$/.test(s)) {
    normalized = s.indexOf("0,") === 0 ? s.replace(",", ".") : s.replace(",", "");
  } else if (/^\d+,\d+$/.test(s)) {
    normalized = s.replace(",", ".");
  }
  var mantissa = Number(normalized);
  var dot = normalized.indexOf(".");
  var mantissaPlaces = dot === -1 ? 0 : normalized.length - dot - 1;
  var value = exponent ? Number(normalized + "e" + exponent) : mantissa;
  var places = mantissaPlaces - exponent;
  // "5m" can be five meters or five million, "2.4B" can be a figure the tool
  // already gave in billions. Those single letters also match the bare number.
  var alt = null;
  if (/^[mbt]$/.test(suffix)) alt = { value: mantissa, places: mantissaPlaces };
  return {
    value: value,
    percent: percent,
    currency: currency,
    normalized: normalized,
    places: places,
    scale: exponent,
    mantissa: mantissa,
    alt: alt,
    ok: Number.isFinite(value),
  };
}

function isBareYear(parsed, text, start, end) {
  if (parsed.currency || parsed.percent) return false;
  if (parsed.places !== 0) return false;
  if (!Number.isInteger(parsed.value)) return false;
  if (parsed.value < 1990 || parsed.value > 2039) return false;
  var after = text.slice(end, end + 16).toLowerCase();
  if (
    /^\s*(eur|usd|gbp|cad|aud|jpy|chf|inr|krw|cny|dollars?|euros?|pounds?|kg|kms?\b|km\b|mi\b|lb\b|lbs\b|oz\b|ms\b|sec|secs|seconds|min|mins|minutes|hours|hrs|px\b|%|×|x\b)/.test(
      after
    )
  ) {
    return false;
  }
  var before = text.slice(Math.max(0, start - 6), start).toLowerCase();
  if (/[$€£¥]\s*$/.test(before)) return false;
  if (/(eur|usd|gbp|cad)\s*$/.test(before)) return false;
  return true;
}

function snippet(text, start, end) {
  var from = Math.max(0, start - 42);
  var to = Math.min(text.length, end + 42);
  var slice = text.slice(from, to).replace(/\s+/g, " ").trim();
  if (from > 0) slice = "…" + slice;
  if (to < text.length) slice = slice + "…";
  return slice;
}

function workflowUserText() {
  if (typeof $ !== "function") return "";
  var chunks = [];
  for (var i = 0; i < TRIGGER_NODE_NAMES.length; i++) {
    try {
      var rows = $(TRIGGER_NODE_NAMES[i]).all();
      for (var r = 0; r < rows.length; r++) {
        var json = rows[r] && rows[r].json ? rows[r].json : {};
        chunks.push(
          flattenObservation(
            json.chatInput || json.body || json.query || json.text || json.message || json.input
          )
        );
      }
    } catch (err) {
      /* That node is not in this workflow. */
    }
  }
  return chunks.filter(Boolean).join("\n");
}

function runN8n() {
  var extra = "";
  try {
    extra = workflowUserText();
  } catch (err) {
    extra = "";
  }
  return $input.all().map(function (item, index) {
    var fibcatch;
    try {
      fibcatch = checkReceipt((item && item.json) || {}, { userText: extra });
    } catch (err) {
      fibcatch = {
        verdict: "FAIL",
        summary:
          "FibCatch could not finish the check: " +
          (err && err.message ? err.message : String(err)),
        unbacked: [],
        numbers: [],
        arithmetic: [],
        toolErrors: [],
        toolGaps: [],
        doubleSends: [],
        cause: {
          label: "answer failure",
          code: "answer_failure",
          handled: false,
          answerAlsoWrong: false,
          reasons: [],
          summary: "Cause: FibCatch could not finish the check, so the cause is unknown.",
        },
        freshness: [],
        stats: {
          claims: 0,
          ignored: 0,
          unbacked: 0,
          backed: 0,
          derived: 0,
          rounded: 0,
          approximate: 0,
          sourceNumbers: 0,
          toolErrors: 0,
          glossedOver: 0,
          toolGaps: 0,
          bluffedGaps: 0,
          doubleSends: 0,
        },
      };
    }
    return {
      json: Object.assign({}, item.json, { fibcatch: fibcatch }),
      pairedItem: { item: index },
    };
  });
}

export { checkReceipt };
