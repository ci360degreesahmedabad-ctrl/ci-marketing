import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import "dotenv/config";
import { randomUUID } from "node:crypto";

test(
  "M7 attribution reconciliation, replay invariance, missing data, role limits, frozen snapshots and cross-client isolation",
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const url = process.env.TEST_DATABASE_URL!;
    assert.ok(new URL(url).pathname.endsWith("_test"));
    process.env.DATABASE_URL = url;
    process.env.NODE_ENV = "test";
    process.env.TRUST_PROXY = "1";

    const { app } = await import("../apps/api/app");
    const { pool } = await import("../apps/api/db");
    const { register } = await import("../apps/api/auth");
    t.after(() => pool.end());

    // Client A (owner + member)
    const emailA = "m7-a-" + randomUUID() + "@example.test";
    const passA = randomUUID();
    await register(emailA, passA, "Client A Brand", "UTC");
    const agentA = request.agent(app);
    const loginA = await agentA
      .post("/api/v1/auth/login")
      .set("x-astra", "1")
      .send({ email: emailA, password: passA })
      .expect(200);
    const postA = (path: string, data: object) =>
      agentA
        .post("/api/v1/" + path)
        .set("x-astra", "1")
        .set("x-csrf", loginA.body.csrf)
        .send(data);

    // Member in Client A (role-limited report access)
    const memberEmail = "m7-mem-" + randomUUID() + "@example.test";
    const memberPass = randomUUID();
    await register(memberEmail, memberPass, "Mem Own", "UTC");
    const inv = await postA("team/invite", {
      email: memberEmail,
      role: "member",
    }).expect(200);
    const memberAgent = request.agent(app);
    await memberAgent
      .post("/api/v1/auth/login")
      .set("x-astra", "1")
      .send({
        email: memberEmail,
        password: memberPass,
        invite: inv.body.token,
      })
      .expect(200);

    // Client B (completely isolated tenant)
    const emailB = "m7-b-" + randomUUID() + "@example.test";
    const passB = randomUUID();
    await register(emailB, passB, "Client B Brand", "UTC");
    const agentB = request.agent(app);
    await agentB
      .post("/api/v1/auth/login")
      .set("x-astra", "1")
      .send({ email: emailB, password: passB })
      .expect(200);

    // Populate Client A full funnel: rep -> form intake -> meeting -> quote -> accept -> receipt
    await postA("reps", { name: "Kiran Rep" }).expect(200);
    const bindA = await postA("intake-bindings", {
      formId: "m7-quote",
      label: "M7 Quote Form",
    }).expect(200);
    const enqPayload = {
      eventId: "m7-evt-" + randomUUID(),
      formId: "m7-quote",
      occurredAt: "2026-12-10T10:00:00Z",
      contact: { email: "buyer-" + randomUUID() + "@example.test" },
      service: "web",
      purpose: "respond_to_quote",
      marketingOptIn: false,
    };
    await request(app)
      .post("/intake/forms")
      .set("Authorization", "Bearer " + bindA.body.token)
      .send(enqPayload)
      .expect(201);

    const compId = (
      await postA("companies", {
        name: "M7 Deal Co",
        stage: "Negotiation",
        amount: "120000",
        currency: "INR",
      }).expect(200)
    ).body.id;
    const contactId = (
      await postA("contacts", {
        companyId: compId,
        name: "Meera",
        role: "CMO",
        email: "meera-" + randomUUID() + "@example.test",
      }).expect(200)
    ).body.id;
    await postA("appointments", {
      bookingId: "m7-mtg-" + randomUUID(),
      contactId,
      title: "Proposal Review",
      scheduledAt: "2026-12-12T10:00:00Z",
      zone: "UTC",
    }).expect(200);
    const q = await postA("quotes", {
      companyId: compId,
      quoteNumber: "M7-Q1",
      serviceLine: "web",
      subtotal: 120000,
      discountPct: 0,
      currency: "INR",
      scopeSummary: "Full agency website delivery",
    }).expect(200);
    const acc = await postA(`quotes/${q.body.id}/accept`, {
      eventId: "m7-sign-" + randomUUID(),
      acceptedBy: "Meera",
      method: "esign",
      acceptedAt: "2026-12-13T10:00:00Z",
    }).expect(200);

    const receiptPayload = {
      receiptKey: "rcpt-" + randomUUID(),
      amount: 120000,
      currency: "INR",
      receivedAt: "2026-12-14T10:00:00Z",
    };
    const path = "invoices/" + acc.body.invoiceId;
    const receipt = (r: object) => postA(path + "/receipts", r);
    await receipt(receiptPayload).expect(409);
    await postA(path + "/approve-billing", {}).expect(200);
    await receipt({ ...receiptPayload, currency: "USD" }).expect(422);
    await receipt({ ...receiptPayload, amount: 1.001 }).expect(422);
    const partial = { ...receiptPayload, receiptKey: "partial", amount: 1 };
    const first = await Promise.all([
      receipt(partial).expect(200),
      receipt(partial).expect(200),
    ]);
    assert.equal(first.filter((r) => r.body.duplicate).length, 1);
    assert.equal(
      (await agentA.get("/api/v1/delivery")).body.invoices[0].status,
      "partially_paid",
    );
    await receipt({ ...partial, amount: 2 }).expect(409);
    await receipt(receiptPayload).expect(409);
    receiptPayload.amount = 119999;
    const final = await receipt(receiptPayload).expect(200);
    assert.equal(final.body.status, "paid");
    await receipt({ ...partial, receiptKey: "extra" }).expect(409);
    const emptyPeriod = { periodStart: "2020-01-01", periodEnd: "2020-01-31" };
    const empty = await postA("reports/snapshots", emptyPeriod).expect(200);
    const past = (
      await agentA.get("/api/v1/reports/snapshots/" + empty.body.id).expect(200)
    ).body.summary;
    for (const value of Object.values(past.totals))
      assert.ok(value === null || value === 0);
    assert.deepEqual(past.bySource, []);
    assert.deepEqual(past.missingData, []);
    const emptyExport = await agentA
      .get("/api/v1/reports/export")
      .query(emptyPeriod)
      .expect(200);
    assert.deepEqual(emptyExport.body.receipts, []);
    const day = await agentA
      .get(
        "/api/v1/reports/attribution?periodStart=2026-12-14&periodEnd=2026-12-14",
      )
      .expect(200);
    assert.equal(day.body.totals.receiptsTotal, 120000);
    assert.equal(day.body.totals.signedDeals, 0);
    await agentA
      .get("/api/v1/reports/attribution?periodStart=2026-12-14")
      .expect(422);

    // 1. Reconciled attribution report for Client A
    const repBefore = await agentA
      .get("/api/v1/reports/attribution")
      .expect(200);
    assert.equal(repBefore.body.totals.sourceEvents, 1);
    assert.equal(repBefore.body.totals.uniqueEnquiries, 1);
    assert.equal(repBefore.body.totals.assignedEnquiries, 1);
    assert.equal(repBefore.body.totals.meetings, 1);
    assert.equal(repBefore.body.totals.signedDeals, 1);
    assert.equal(repBefore.body.totals.invoicesCount, 1);
    assert.equal(repBefore.body.totals.receiptsTotal, 120000);
    assert.equal(repBefore.body.attributionRule, "first_touch");
    assert.ok(Array.isArray(repBefore.body.missingData));

    // 2. Replaying both the intake event AND payment receipt leaves totals UNCHANGED!
    await request(app)
      .post("/intake/forms")
      .set("Authorization", "Bearer " + bindA.body.token)
      .send(enqPayload)
      .expect(200);
    const dupRcpt = await postA(
      `invoices/${acc.body.invoiceId}/receipts`,
      receiptPayload,
    ).expect(200);
    assert.equal(dupRcpt.body.duplicate, true);

    const repAfter = await agentA
      .get("/api/v1/reports/attribution")
      .expect(200);
    assert.deepEqual(repAfter.body.totals, repBefore.body.totals);

    // 3. Freeze reporting period & owner approval to share
    const snap = await postA("reports/snapshots", {
      periodStart: "2026-12-01",
      periodEnd: "2026-12-31",
      attributionRule: "first_touch",
    }).expect(200);
    assert.equal(snap.body.status, "frozen");
    await postA(`reports/snapshots/${snap.body.id}/approve`, {}).expect(200);

    // 4. Role-limited reporting: member sees redacted financial details & cannot export (403)
    const memReport = await memberAgent
      .get("/api/v1/reports/attribution")
      .expect(200);
    assert.equal(memReport.body.financialDetailsRedacted, true);
    assert.equal(memReport.body.totals.receiptsTotal, null);
    await memberAgent.get("/api/v1/reports/export").expect(403);

    // 5. Cross-client isolation: Client B sees 0 totals, cannot view Client A's snapshot, and cannot export Client A's data
    const repB = await agentB.get("/api/v1/reports/attribution").expect(200);
    assert.equal(repB.body.totals.sourceEvents, 0);
    assert.equal(repB.body.totals.uniqueEnquiries, 0);
    assert.equal(repB.body.totals.signedDeals, 0);
    assert.equal(repB.body.totals.receiptsTotal, 0);
    await agentB.get(`/api/v1/reports/snapshots/${snap.body.id}`).expect(404);
    const exportB = await agentB.get("/api/v1/reports/export").expect(200);
    assert.equal(exportB.body.snapshots.length, 0);
    assert.equal(exportB.body.receipts.length, 0);
  },
);
