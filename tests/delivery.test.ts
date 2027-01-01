import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { serviceLines, buildScopedBrief } from "../packages/shared/index";

test("scoped briefs cover all 8 agency service lines", () => {
  assert.equal(serviceLines.length, 8);
  for (const line of serviceLines) {
    const b = buildScopedBrief(line, "Acme India", "Q1 campaign scope");
    assert.equal(b.serviceLine, line);
    assert.ok(b.deliverables.length >= 3);
    assert.ok(b.approvalGates.length >= 1);
  }
});

test(
  "M6 quote versions, discount authority, acceptance evidence, idempotent order handoff and approval-controlled billing/publish/spend",
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const url = process.env.TEST_DATABASE_URL!;
    assert.ok(new URL(url).pathname.endsWith("_test"));
    process.env.DATABASE_URL = url;
    process.env.NODE_ENV = "test";
    process.env.TRUST_PROXY = "1";

    const { app } = await import("../apps/api/app");
    const { pool, scope } = await import("../apps/api/db");
    const { register } = await import("../apps/api/auth");
    t.after(() => pool.end());

    // Workspace owner
    const ownerEmail = "m6-owner-" + randomUUID() + "@example.test";
    const ownerPass = randomUUID();
    const reg = await register(ownerEmail, ownerPass, "M6 Agency", "Asia/Kolkata");
    const wA = reg.w;
    const sA = scope(wA);
    const ownerAgent = request.agent(app);
    const ownerLogin = await ownerAgent
      .post("/api/v1/auth/login")
      .set("x-astra", "1")
      .send({ email: ownerEmail, password: ownerPass })
      .expect(200);
    const ownerPost = (path: string, data: object) =>
      ownerAgent
        .post("/api/v1/" + path)
        .set("x-astra", "1")
        .set("x-csrf", ownerLogin.body.csrf)
        .send(data);

    // Invite an editor to test discount authority (>10% requires owner approval)
    const editorEmail = "m6-editor-" + randomUUID() + "@example.test";
    const editorPass = randomUUID();
    await register(editorEmail, editorPass, "Editor Own", "UTC");
    const inv = await ownerPost("team/invite", {
      email: editorEmail,
      role: "editor",
    }).expect(200);
    const editorAgent = request.agent(app);
    const editorLogin = await editorAgent
      .post("/api/v1/auth/login")
      .set("x-astra", "1")
      .send({ email: editorEmail, password: editorPass, invite: inv.body.token })
      .expect(200);
    const editorPost = (path: string, data: object) =>
      editorAgent
        .post("/api/v1/" + path)
        .set("x-astra", "1")
        .set("x-csrf", editorLogin.body.csrf)
        .send(data);

    const compId = (
      await ownerPost("companies", {
        name: "Gujarat Exports " + randomUUID().slice(0, 6),
        stage: "Negotiation",
        amount: "200000",
        currency: "INR",
      }).expect(200)
    ).body.id as string;

    const qNum = "Q-2026-" + randomUUID().slice(0, 6);

    // 1. Editor creates v1 with 5% discount -> within authority (approved)
    const q1 = await editorPost("quotes", {
      companyId: compId,
      quoteNumber: qNum,
      serviceLine: "web",
      subtotal: 100000,
      discountPct: 5,
      currency: "INR",
      scopeSummary: "Corporate website redesign + CMS",
    }).expect(200);
    assert.equal(q1.body.versionNo, 1);
    assert.equal(q1.body.status, "approved");

    // 2. Editor creates v2 with 20% discount -> supersedes v1, requires owner discount approval!
    const q2 = await editorPost("quotes", {
      companyId: compId,
      quoteNumber: qNum,
      serviceLine: "advertising",
      subtotal: 200000,
      discountPct: 20,
      currency: "INR",
      scopeSummary: "Q1 Google + Meta performance ads & creative suite",
    }).expect(200);
    assert.equal(q2.body.versionNo, 2);
    assert.equal(q2.body.status, "pending_discount_approval");
    assert.equal((await sA.get("quotes", q1.body.id)).status, "superseded");

    const acceptPayload = {
      eventId: "sign-evt-" + randomUUID(),
      acceptedBy: "Vikram Patel",
      method: "esign",
      acceptedAt: "2026-12-15T10:00:00Z",
    };

    // Cannot accept before discount approval, and editor cannot approve discount
    await editorPost(`quotes/${q2.body.id}/accept`, acceptPayload).expect(409);
    await editorPost(`quotes/${q2.body.id}/approve-discount`, {}).expect(403);

    // Owner approves discount
    await ownerPost(`quotes/${q2.body.id}/approve-discount`, {}).expect(200);
    assert.equal((await sA.get("quotes", q2.body.id)).status, "approved");

    // 3. Concurrent / duplicate signed event creates ONE project, ONE kickoff, ONE draft invoice!
    const [acc1, acc2] = await Promise.all([
      ownerPost(`quotes/${q2.body.id}/accept`, acceptPayload),
      ownerPost(`quotes/${q2.body.id}/accept`, acceptPayload),
    ]);
    assert.equal(acc1.status, 200);
    assert.equal(acc2.status, 200);
    assert.equal(acc1.body.projectId, acc2.body.projectId);
    assert.equal(acc1.body.kickoffId, acc2.body.kickoffId);
    assert.equal(acc1.body.invoiceId, acc2.body.invoiceId);

    // Later replay of same signed event also returns identical IDs
    const accReplay = await ownerPost(
      `quotes/${q2.body.id}/accept`,
      acceptPayload,
    ).expect(200);
    assert.equal(accReplay.body.duplicate, true);
    assert.equal(accReplay.body.projectId, acc1.body.projectId);

    const projects = await sA.list(
      "SELECT * FROM projects WHERE w=? AND quoteId=?",
      [q2.body.id],
    );
    const kickoffs = await sA.list(
      "SELECT * FROM project_kickoffs WHERE w=? AND projectId=?",
      [acc1.body.projectId],
    );
    const invoices = await sA.list(
      "SELECT * FROM draft_invoices WHERE w=? AND quoteId=?",
      [q2.body.id],
    );
    assert.equal(projects.length, 1);
    assert.equal(kickoffs.length, 1);
    assert.equal(invoices.length, 1);

    // Company moved cleanly to Order / won
    const companyRow = await sA.get("companies", compId);
    assert.equal(companyRow.stage, "Order");
    assert.equal(companyRow.status, "won");

    // 4. Billing, publication and spend remain approval-controlled (off by default, owner-only)
    assert.equal(projects[0].publishApproved, 0);
    assert.equal(projects[0].spendApproved, 0);
    assert.equal(invoices[0].status, "draft");
    assert.equal(Number(invoices[0].amount), 160000); // 200,000 - 20%

    await editorPost(`invoices/${invoices[0].id}/approve-billing`, {}).expect(403);
    await editorPost(`projects/${projects[0].id}/approve-controls`, {
      publishApproved: true,
      spendApproved: true,
    }).expect(403);

    await ownerPost(`invoices/${invoices[0].id}/approve-billing`, {}).expect(200);
    await ownerPost(`projects/${projects[0].id}/approve-controls`, {
      publishApproved: true,
      spendApproved: true,
    }).expect(200);

    assert.equal(
      (await sA.get("draft_invoices", invoices[0].id)).status,
      "approved_for_billing",
    );
    assert.equal((await sA.get("projects", projects[0].id)).spendApproved, 1);
  },
);
