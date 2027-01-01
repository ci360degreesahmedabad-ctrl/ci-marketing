import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import "dotenv/config";
import { randomUUID } from "node:crypto";

test(
  "M2 permission checks, suppression, capacity routing, SLA escalation and withdrawal replay",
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
    const { escalateOverdueEnquiries, processIntakeOutbox } =
      await import("../apps/api/intake");
    t.after(() => pool.end());

    // Workspace A with 1 rep and capacity=1
    const emailA = "m2-a-" + randomUUID() + "@example.test";
    const passA = randomUUID();
    const regA = await register(emailA, passA, "M2 Client A", "Asia/Kolkata");
    const wA = regA.w;
    const sA = scope(wA);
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

    const rep1 = (await postA("reps", { name: "Aarav Rep" }).expect(200)).body
      .id;

    // Configure routing rules: Asia/Kolkata, 09:00-18:00 Mon-Fri, 60m SLA, capacity 1
    await postA("routing-rules", {
      zone: "Asia/Kolkata",
      workStart: "09:00",
      workEnd: "18:00",
      workDays: "1,2,3,4,5",
      slaMinutes: 60,
      repCapacity: 1,
      fallbackQueueName: "Agency Overflow Queue",
    }).expect(200);

    const formId = "m2-quote-" + randomUUID().slice(0, 8);
    const bindA = await postA("intake-bindings", {
      formId,
      label: "M2 Quote Form",
    }).expect(200);

    // 1. Enquiry #1 within capacity -> assigned to rep1 with IST business-hours deadline
    // Friday 2026-12-04 17:30 IST (12:00Z) + 60m business SLA = Mon 2026-12-07 09:30 IST (04:00Z)
    const e1 = await request(app)
      .post("/intake/forms")
      .set("Authorization", "Bearer " + bindA.body.token)
      .send({
        eventId: "m2-e1-" + randomUUID(),
        formId,
        occurredAt: "2026-12-04T12:00:00Z",
        contact: { email: "lead1-" + randomUUID() + "@example.test" },
        service: "website",
        purpose: "respond_to_quote",
        marketingOptIn: false,
      })
      .expect(201);
    assert.equal(e1.body.repId, rep1);
    assert.equal(e1.body.queueStatus, "assigned");
    assert.equal(
      new Date(e1.body.responseDueAt).toISOString(),
      "2026-12-07T04:00:00.000Z",
    );

    // 2. Enquiry #2 when rep1 is at capacity (1/1) -> unowned lead in fallback queue
    const e2 = await request(app)
      .post("/intake/forms")
      .set("Authorization", "Bearer " + bindA.body.token)
      .send({
        eventId: "m2-e2-" + randomUUID(),
        formId,
        occurredAt: "2026-12-07T05:00:00Z",
        contact: { email: "lead2-" + randomUUID() + "@example.test" },
        service: "seo",
        purpose: "consultation",
        marketingOptIn: false,
      })
      .expect(201);
    assert.equal(e2.body.repId, null);
    assert.equal(e2.body.queueStatus, "fallback_queue");

    // 3. Overdue escalation fires ONCE per deadline
    const esc1 = await escalateOverdueEnquiries(
      wA,
      new Date("2026-12-07T04:05:00Z"),
    );
    assert.equal(esc1.escalated, 1);
    const esc2 = await escalateOverdueEnquiries(
      wA,
      new Date("2026-12-07T04:10:00Z"),
    );
    assert.equal(esc2.escalated, 0);
    const escalations = await sA.list(
      "SELECT * FROM enquiry_escalations WHERE w=? AND enquiryId=?",
      [e1.body.enquiryId],
    );
    assert.equal(escalations.length, 1);

    // 4. Marketing opt-in enquiry -> queues promotional outbox; withdrawal cancels it & survives replay
    const promoEmail = "promo-" + randomUUID() + "@example.test";
    const promoPayload = {
      eventId: "m2-promo-" + randomUUID(),
      formId,
      occurredAt: "2026-12-07T05:10:00Z",
      contact: { email: promoEmail },
      service: "advertising",
      purpose: "demo_request",
      marketingOptIn: true,
    };
    const e3 = await request(app)
      .post("/intake/forms")
      .set("Authorization", "Bearer " + bindA.body.token)
      .send(promoPayload)
      .expect(201);
    const promoOutboxBefore = await sA.first(
      "SELECT * FROM intake_outbox WHERE w=? AND enquiryId=? AND promotional=1",
      [e3.body.enquiryId],
    );
    assert.equal(promoOutboxBefore.status, "queued");

    // Withdraw enquiry #3
    await postA("enquiries/" + e3.body.enquiryId + "/withdraw", {
      version: 1,
    }).expect(200);
    const promoOutboxAfter = await sA.first(
      "SELECT * FROM intake_outbox WHERE w=? AND enquiryId=? AND promotional=1",
      [e3.body.enquiryId],
    );
    assert.equal(promoOutboxAfter.status, "cancelled");

    // Replay original promo payload -> withdrawal MUST survive replay
    const replayed = await request(app)
      .post("/intake/forms")
      .set("Authorization", "Bearer " + bindA.body.token)
      .send(promoPayload)
      .expect(200);
    assert.equal(replayed.body.duplicate, true);
    assert.equal(replayed.body.status, "withdrawn");
    assert.equal(replayed.body.permissionStatus, "withdrawn");
    const promoOutboxPostReplay = await sA.first(
      "SELECT * FROM intake_outbox WHERE w=? AND enquiryId=? AND promotional=1",
      [e3.body.enquiryId],
    );
    assert.equal(promoOutboxPostReplay.status, "cancelled");

    // Worker run must never dispatch a cancelled promotional item
    await processIntakeOutbox(wA);
    const sentPromo = await sA.first(
      "SELECT COUNT(*) n FROM intake_outbox WHERE w=? AND enquiryId=? AND promotional=1 AND status='done'",
      [e3.body.enquiryId],
    );
    assert.equal(Number(sentPromo.n), 0);

    // 5. Declined request: new enquiry for suppressed/withdrawn email -> declined, 0 outbox items
    const declined = await request(app)
      .post("/intake/forms")
      .set("Authorization", "Bearer " + bindA.body.token)
      .send({
        eventId: "m2-declined-" + randomUUID(),
        formId,
        occurredAt: "2026-12-07T06:00:00Z",
        contact: { email: promoEmail },
        service: "social",
        purpose: "respond_to_quote",
        marketingOptIn: true,
      })
      .expect(201);
    assert.equal(declined.body.status, "declined");
    assert.equal(declined.body.permissionStatus, "suppressed");
    assert.equal(declined.body.queueStatus, "declined");
    const declinedOutbox = await sA.list(
      "SELECT * FROM intake_outbox WHERE w=? AND enquiryId=?",
      [declined.body.enquiryId],
    );
    assert.equal(declinedOutbox.length, 0);

    // Channel & purpose consent history is recorded without raw email
    const ch = await sA.list("SELECT * FROM consent_history WHERE w=?", []);
    assert.ok(ch.length >= 4);
    assert.ok(ch.some((r) => r.status === "withdrawn"));
    assert.ok(ch.some((r) => r.status === "declined"));
    assert.ok(ch.every((r) => !String(r.evidence).includes(promoEmail)));
  },
);
