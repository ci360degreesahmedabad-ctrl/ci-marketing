import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  article,
  company,
  computeBusinessDeadline,
  contact,
  defaultProductName,
  health,
  day,
  qualify,
  next,
  stages,
  type Deal,
} from "../packages/shared/index";
import { parseReply, validateLead, validateLeads } from "../apps/api/ai";
import { example } from "../apps/api/outreach";
const at = new Date("2026-08-19T11:00:00Z");
test("seven-day boundary, closed deals and duplicate tasks", () => {
  const deal = {
    created: "2026-08-12T11:00:00Z",
    stage: "Suspect",
    status: "active",
    due: "2026-08-19",
  } as Deal;
  assert.equal(health(deal, "UTC", new Date(+at - 1)).cold, false);
  assert.deepEqual(health(deal, "UTC", at), {
    active: true,
    cold: true,
    due: true,
    queue: true,
    won: false,
  });
  for (const status of ["won", "declined"])
    assert.equal(health({ ...deal, status }, "UTC", at).queue, false);
  assert.equal(
    health({ ...deal, lastAt: at.toISOString() }, "UTC", at).cold,
    false,
  );
});
test("local day, explicit promotion and timing", () => {
  assert.equal(
    day("America/New_York", new Date("2026-11-01T03:00:00Z")),
    "2026-10-31",
  );
  assert.equal(qualify(true, 84), false);
  assert.equal(qualify(false, 85), false);
  assert.equal(qualify(true, 85), true);
  const second = next(1, at)!;
  assert.equal(+second - +at, 3 * 86400000);
  assert.equal(+next(2, second)! - +at, 7 * 86400000);
  assert.equal(next(3), null);
});
test("reject missing or fabricated financial and person evidence", () => {
  const text = "Atlas atlas.example reported USD 12 million FY2025";
  const f = {
    field: "turnover",
    detail: "12 million",
    excerpt: text,
    currency: "USD",
    fiscalYear: "FY2025",
  };
  const item = {
    name: "Atlas",
    domain: "atlas.example",
    score: 85,
    reason: "Regional expansion",
    contacts: [],
    facts: [f],
  };
  assert.equal(validateLead(item, text).score, 85);
  for (const bad of [
    {},
    { ...item, score: 101 },
    { ...item, facts: [{ ...f, currency: undefined }] },
    { ...item, facts: [{ ...f, fiscalYear: "FY2024" }] },
    { ...item, contacts: [{ name: "Fake", role: "Owner", excerpt: text }] },
  ])
    assert.throws(() => validateLead(bad, text));
});
test("one unproven lead does not discard the page", () => {
  const text = "Atlas atlas.example";
  const good = {
    name: "Atlas",
    domain: "atlas.example",
    score: 85,
    reason: "Regional expansion",
    contacts: [],
    facts: [],
  };
  const bad = { ...good, name: "Invented" };
  assert.deepEqual(
    validateLeads([bad, good], text).map((l) => l.name),
    ["Atlas"],
  );
  assert.deepEqual(validateLeads([], text), []);
  assert.throws(() => validateLeads([bad], text), /No lead/);
});
test("optional links may be blank but not unsafe", () => {
  const deal = { name: "A", stage: "Suspect", amount: "1", currency: "USD" };
  const person = { name: "A", role: "CEO" };
  const news = { title: "A", category: "B", posted: "2026-01-01", body: "x" };
  assert.equal(company.parse({ ...deal, presentation: "" }).presentation, "");
  assert.equal(contact.parse({ ...person, linkedin: "" }).linkedin, "");
  assert.equal(article.parse({ ...news, url: "" }).url, "");
  for (const url of [
    "nonsense",
    "http://example.com",
    "https://user:pass@example.com",
    "javascript:alert(1)",
  ])
    assert.equal(article.safeParse({ ...news, url }).success, false, url);
  for (const linkedin of ["nonsense", "https://www.linkedin.com/company/a"])
    assert.equal(contact.safeParse({ ...person, linkedin }).success, false);
  assert.ok(
    contact.safeParse({ ...person, linkedin: "https://www.linkedin.com/in/a" })
      .success,
  );
});
test("read AI replies with thinking, fences or cut-offs", () => {
  const reply = (text: string, stop_reason = "end_turn") => ({
    stop_reason,
    content: [
      { type: "thinking", thinking: "" },
      { type: "text", text },
    ],
  });
  for (const text of [
    '[{"a":1}]',
    '```json\n[{"a":1}]\n```',
    'Here you go:\n```\n[{"a":1}]\n```\nDone.',
  ])
    assert.deepEqual(parseReply(reply(text)), [{ a: 1 }]);
  assert.throws(() => parseReply(reply('[{"a"', "max_tokens")), /cut short/);
  assert.throws(() => parseReply(reply("", "refusal")), /declined/);
  assert.throws(() => parseReply(reply("Sorry")), /not valid JSON/);
});
test("per-person drafts and independent channel messages", () => {
  const b = {
    sender: "Alex",
    contactId: "",
    offer: "a pilot",
    cta: "Time tomorrow?",
    tone: "Warm",
  };
  const a = example("Maya Rahman", "Atlas", b);
  assert.notEqual(
    a.email[0].body,
    example("Omar Nasser", "Atlas", b).email[0].body,
  );
  assert.equal(a.email.length, 3);
  assert.notDeepEqual(a.email, a.linkedin);
});
test("default brand, CRM stages, package compatibility and n8n templates", () => {
  assert.equal(defaultProductName, "CI360Degrees Marketing Automation");
  assert.deepEqual(
    [...stages],
    ["Suspect", "Prospect", "Approach", "Negotiation", "Closure", "Order"],
  );
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert.equal(pkg.name, "astra");
  const expected: Array<[string, string, string]> = [
    ["n8n/search.json", "http://api:4180/automation/tick", "CONFIGURE_search"],
    [
      "n8n/delivery.json",
      "http://api:4180/outreach/tick",
      "CONFIGURE_delivery",
    ],
    ["n8n/events.json", "http://api:4180/outreach/event", "CONFIGURE_events"],
  ];
  for (const [file, url, credId] of expected) {
    const wf = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(wf.active, false, file);
    assert.equal(wf.settings.saveDataSuccessExecution, "none", file);
    assert.equal(wf.settings.saveDataErrorExecution, "none", file);
    const post = wf.nodes.find((n: { id: string }) => n.id === "post");
    assert.equal(post.parameters.method, "POST", file);
    assert.equal(post.parameters.url, url, file);
    assert.equal(post.parameters.genericAuthType, "httpHeaderAuth", file);
    assert.equal(post.credentials.httpHeaderAuth.id, credId, file);
    assert.equal(wf.settings.saveManualExecutions, false);
    assert.equal(wf.settings.saveExecutionProgress, false);
    assert.equal(post.parameters.options.timeout, 30000);
    assert.equal(
      post.parameters.options.redirect.redirect.followRedirects,
      false,
    );
    assert.equal(post.retryOnFail, false);
    const start = wf.nodes[0];
    assert.equal(wf.connections[start.name].main[0][0].node, post.name);
    if (credId === "CONFIGURE_events") {
      assert.ok(start.webhookId);
      assert.equal(start.parameters.path, "astra-events");
      assert.equal(start.parameters.authentication, "headerAuth");
      assert.equal(start.credentials.httpHeaderAuth.id, "PROVIDER_SECRET");
      assert.equal(start.parameters.responseMode, "lastNode");
      for (const field of [
        "eventKey",
        "contactId",
        "kind",
        "attemptId",
        "receipt",
      ])
        assert.ok(post.parameters.jsonBody.includes("$json.body." + field));
    } else {
      assert.deepEqual(start.parameters.rule.interval, [
        { field: "minutes", minutesInterval: 15 },
      ]);
    }
  }
  const sbWf = JSON.parse(readFileSync("n8n/sellbird-feed.json", "utf8"));
  assert.equal(sbWf.active, false);
  assert.equal(sbWf.settings.saveDataSuccessExecution, "none");
  assert.equal(sbWf.settings.saveDataErrorExecution, "none");
  const sbWebhook = sbWf.nodes.find((n: { id: string }) => n.id === "webhook");
  assert.equal(sbWebhook.webhookId, "ci360-sellbird-feed-webhook");
  assert.equal(
    sbWebhook.parameters.path,
    "ci360-sellbird-feed-CONFIGURE_WORKSPACE_ID",
  );
  assert.equal(sbWebhook.parameters.authentication, "headerAuth");
  assert.equal(
    sbWebhook.credentials.httpHeaderAuth.id,
    "CONFIGURE_SELLBIRD_HEADER",
  );
  const sbSign = sbWf.nodes.find((n: { id: string }) => n.id === "sign");
  assert.equal(sbSign.parameters.action, "hmac");
  assert.equal(sbSign.parameters.type, "SHA256");
  assert.equal(sbSign.typeVersion, 2);
  assert.equal(sbSign.parameters.secret, undefined);
  assert.equal(sbSign.credentials.crypto.id, "CONFIGURE_SELLBIRD_HMAC");
  const sbSend = sbWf.nodes.find((n: { id: string }) => n.id === "send");
  assert.equal(
    sbSend.parameters.url,
    "http://api:4180/intake/sellbird/CONFIGURE_WORKSPACE_ID",
  );
  assert.equal(sbSend.retryOnFail, false);
});
test("business-hours SLA deadline respects time zone and weekends", () => {
  const ist = {
    zone: "Asia/Kolkata",
    workStart: "09:00",
    workEnd: "18:00",
    workDays: "1,2,3,4,5",
  };
  // Friday 2026-12-04 17:30 IST = 12:00Z -> 60m SLA uses 30m Fri + 30m Mon 09:00-09:30 IST = Mon 04:00Z
  const due = computeBusinessDeadline(
    new Date("2026-12-04T12:00:00Z"),
    60,
    ist,
  );
  assert.equal(due.toISOString(), "2026-12-07T04:00:00.000Z");
  // Within business hours: Mon 10:00Z UTC + 45m = 10:45Z
  const utcDue = computeBusinessDeadline(new Date("2026-12-07T10:00:00Z"), 45, {
    zone: "UTC",
    workStart: "09:00",
    workEnd: "18:00",
    workDays: "1,2,3,4,5",
  });
  assert.equal(utcDue.toISOString(), "2026-12-07T10:45:00.000Z");
});
