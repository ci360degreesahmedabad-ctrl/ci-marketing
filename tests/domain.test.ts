import { test } from "node:test";
import assert from "node:assert/strict";
import {
  health,
  day,
  qualify,
  next,
  type Deal,
} from "../packages/shared/index";
import { validateLead } from "../apps/api/ai";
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
