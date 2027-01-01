import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import "dotenv/config";
import { randomUUID } from "node:crypto";

test(
  "M1 workspace isolation and first-party form intake",
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const url = process.env.TEST_DATABASE_URL!;
    assert.ok(new URL(url).pathname.endsWith("_test"));
    process.env.DATABASE_URL = url;
    process.env.NODE_ENV = "test";
    process.env.TRUST_PROXY = "1";

    const { app } = await import("../apps/api/app");
    const { pool, scope, one } = await import("../apps/api/db");
    const { register } = await import("../apps/api/auth");
    const { processIntakeOutbox, ingestFirstPartyEnquiry } =
      await import("../apps/api/intake");
    t.after(() => pool.end());

    // Workspace A (isolated client with 1 rep)
    const emailA = "client-a-" + randomUUID() + "@example.test";
    const passA = randomUUID();
    const regA = await register(emailA, passA, "Client A Agency", "UTC");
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
    await postA("reps", { name: "Rep Alpha" }).expect(200);

    // Workspace B (isolated second client with NO reps initially -> tests fallback queue too)
    const emailB = "client-b-" + randomUUID() + "@example.test";
    const passB = randomUUID();
    const regB = await register(emailB, passB, "Client B Agency", "UTC");
    const wB = regB.w;
    const agentB = request.agent(app);
    const loginB = await agentB
      .post("/api/v1/auth/login")
      .set("x-astra", "1")
      .send({ email: emailB, password: passB })
      .expect(200);
    const postB = (path: string, data: object) =>
      agentB
        .post("/api/v1/" + path)
        .set("x-astra", "1")
        .set("x-csrf", loginB.body.csrf)
        .send(data);

    // Bind form to Workspace A and Workspace B independently
    const formId = "agency-quote-" + randomUUID().slice(0, 8);
    const bindA = await postA("intake-bindings", {
      formId,
      label: "Client A Quote Form",
    }).expect(200);
    assert.ok(bindA.body.id);
    assert.ok(bindA.body.token && bindA.body.token.length >= 32);

    const bindB = await postB("intake-bindings", {
      formId,
      label: "Client B Quote Form",
    }).expect(200);
    assert.ok(bindB.body.token);

    // Bindings list must never expose secretHash or raw token
    const listBindingsA = await agentA
      .get("/api/v1/intake-bindings")
      .expect(200);
    assert.ok(
      listBindingsA.body.every(
        (b: Record<string, unknown>) => !b.secretHash && !b.token,
      ),
    );

    const basePayload = {
      eventId: "sample-form-0042-" + randomUUID(),
      formId,
      occurredAt: "2026-12-01T09:00:00Z",
      contact: { email: "alex-" + randomUUID() + "@example.test" },
      service: "website",
      purpose: "respond_to_quote",
      marketingOptIn: false,
    };

    // 1. Invalid authentication -> 401
    await request(app)
      .post("/intake/forms")
      .set("Authorization", "Bearer " + "0".repeat(64))
      .send(basePayload)
      .expect(401);

    // 2. Unknown form for authenticated binding -> 404
    await request(app)
      .post("/intake/forms")
      .set("Authorization", "Bearer " + bindA.body.token)
      .send({ ...basePayload, formId: "unknown-form" })
      .expect(404);

    // 3. Conflicting caller-supplied workspace ID -> 403
    await request(app)
      .post("/intake/forms")
      .set("Authorization", "Bearer " + bindA.body.token)
      .send({ ...basePayload, workspaceId: wB })
      .expect(403);
    await request(app)
      .post("/intake/forms")
      .set("Authorization", "Bearer " + bindA.body.token)
      .set("X-Workspace-Id", wB)
      .send(basePayload)
      .expect(403);

    // 4. Concurrent duplicate submissions -> 1 enquiry, 1 assignment, 1 outbox item
    const [r1, r2] = await Promise.all([
      request(app)
        .post("/intake/forms")
        .set("Authorization", "Bearer " + bindA.body.token)
        .send(basePayload),
      request(app)
        .post("/intake/forms")
        .set("Authorization", "Bearer " + bindA.body.token)
        .send(basePayload),
    ]);
    assert.deepEqual([r1.status, r2.status].sort(), [200, 201]);
    assert.equal(r1.body.enquiryId, r2.body.enquiryId);
    const enquiryIdA = r1.body.enquiryId as string;
    assert.equal(r1.body.permissionStatus, "reply_only");
    assert.equal(r1.body.queueStatus, "assigned");
    assert.ok(r1.body.repId);

    const enqRows = await sA.list(
      "SELECT * FROM enquiries WHERE w=? AND eventId=?",
      [basePayload.eventId],
    );
    assert.equal(enqRows.length, 1);
    const outboxRows = await sA.list(
      "SELECT * FROM intake_outbox WHERE w=? AND enquiryId=?",
      [enquiryIdA],
    );
    assert.equal(outboxRows.length, 1);
    assert.equal(outboxRows[0].promotional, 0);
    assert.equal(outboxRows[0].status, "queued");

    // 5. Later replay returns original result without duplicating
    const replay = await request(app)
      .post("/intake/forms")
      .set("Authorization", "Bearer " + bindA.body.token)
      .send(basePayload)
      .expect(200);
    assert.equal(replay.body.duplicate, true);
    assert.equal(replay.body.enquiryId, enquiryIdA);

    // 6. Conflicting payload for same eventId -> quarantined (409), original intact
    const conflict = await request(app)
      .post("/intake/forms")
      .set("Authorization", "Bearer " + bindA.body.token)
      .send({ ...basePayload, service: "seo-retainer" })
      .expect(409);
    assert.equal(conflict.body.quarantined, true);
    assert.ok(conflict.body.quarantineId);
    const original = await sA.get("enquiries", enquiryIdA);
    assert.equal(original.service, "website");
    // Audit & quarantine must not leak raw personal email
    const audits = await sA.list("SELECT * FROM audit WHERE w=?", []);
    assert.ok(
      audits.every(
        (a) => !String(a.action + a.target).includes(basePayload.contact.email),
      ),
    );
    const qRow = await sA.get("intake_quarantine", conflict.body.quarantineId);
    assert.ok(!String(qRow.summary).includes(basePayload.contact.email));

    // 7. Two clients using the SAME provider eventId both succeed independently
    // Client B has no reps, so it routes to fallback_queue
    const clientBRes = await request(app)
      .post("/intake/forms")
      .set("Authorization", "Bearer " + bindB.body.token)
      .send(basePayload)
      .expect(201);
    assert.notEqual(clientBRes.body.enquiryId, enquiryIdA);
    assert.equal(clientBRes.body.repId, null);
    assert.equal(clientBRes.body.queueStatus, "fallback_queue");

    // 8. Wrong-client read and export rejected / isolated
    await agentB.get("/api/v1/enquiries/" + enquiryIdA).expect(404);
    const listB = await agentB.get("/api/v1/enquiries").expect(200);
    assert.ok(
      listB.body.items.every(
        (e: { id: string }) => e.id !== enquiryIdA,
      ),
    );
    const exportB = await agentB.get("/api/v1/enquiries/export").expect(200);
    assert.ok(
      exportB.body.enquiries.every(
        (e: { id: string }) => e.id !== enquiryIdA,
      ),
    );
    assert.ok(
      exportB.body.bindings.every(
        (b: Record<string, unknown>) => !b.secretHash,
      ),
    );

    // 9. Contact linking with sufficient evidence & two genuine requests stay separate enquiries
    const compId = (
      await postA("companies", {
        name: "Link Co " + randomUUID(),
        stage: "Suspect",
        amount: "1000",
        currency: "INR",
      }).expect(200)
    ).body.id;
    const knownEmail = "repeat-" + randomUUID() + "@example.test";
    const contactId = (
      await postA("contacts", {
        companyId: compId,
        name: "Repeat Buyer",
        role: "Founder",
        email: knownEmail,
      }).expect(200)
    ).body.id;
    const reqOne = await request(app)
      .post("/intake/forms")
      .set("Authorization", "Bearer " + bindA.body.token)
      .send({
        ...basePayload,
        eventId: "genuine-1-" + randomUUID(),
        contact: { email: knownEmail.toUpperCase() },
      })
      .expect(201);
    const reqTwo = await request(app)
      .post("/intake/forms")
      .set("Authorization", "Bearer " + bindA.body.token)
      .send({
        ...basePayload,
        eventId: "genuine-2-" + randomUUID(),
        service: "seo",
        contact: { email: knownEmail },
      })
      .expect(201);
    assert.equal(reqOne.body.contactId, contactId);
    assert.equal(reqTwo.body.contactId, contactId);
    assert.notEqual(reqOne.body.enquiryId, reqTwo.body.enquiryId);

    // 10. Unavailable worker -> outbox stays queued, then processes cleanly when worker runs
    assert.equal(
      (await sA.first("SELECT status FROM intake_outbox WHERE w=? AND enquiryId=?", [reqOne.body.enquiryId])).status,
      "queued",
    );
    // 11. Withdrawal before dispatch cancels queued outbox and guarantees zero promotional sends
    await postA("enquiries/" + reqTwo.body.enquiryId + "/withdraw", {
      version: 1,
    }).expect(200);
    const withdrawnOutbox = await sA.first(
      "SELECT status, promotional FROM intake_outbox WHERE w=? AND enquiryId=?",
      [reqTwo.body.enquiryId],
    );
    assert.equal(withdrawnOutbox.status, "cancelled");
    assert.equal(withdrawnOutbox.promotional, 0);

    // Run worker outbox processing for workspace A
    await processIntakeOutbox(wA);
    await processIntakeOutbox(wA);
    await processIntakeOutbox(wA);
    const doneOutbox = await sA.first(
      "SELECT status, promotional FROM intake_outbox WHERE w=? AND enquiryId=?",
      [enquiryIdA],
    );
    assert.equal(doneOutbox.status, "done");
    assert.equal(doneOutbox.promotional, 0);
    // Zero promotional outbox items anywhere in workspace A for marketingOptIn: false
    const promoCount = await sA.first(
      "SELECT COUNT(*) n FROM intake_outbox WHERE w=? AND promotional=1",
    );
    assert.equal(Number(promoCount.n), 0);

    // Visible history on single enquiry read
    const detail = await agentA
      .get("/api/v1/enquiries/" + enquiryIdA)
      .expect(200);
    assert.ok(detail.body.history.length >= 3);
    assert.ok(
      detail.body.history.some(
        (h: { eventType: string }) => h.eventType === "payload_quarantined",
      ),
    );

    // 12. Database failure during commit leaves no partial state, and retry succeeds
    const retryEventId = "retry-after-db-fail-" + randomUUID();
    const bindingRow = await one(
      "SELECT * FROM intake_bindings WHERE w=? AND id=?",
      [wA, bindA.body.id],
    );
    await assert.rejects(
      () =>
        ingestFirstPartyEnquiry(
          bindingRow,
          { ...basePayload, eventId: retryEventId },
          async () => {
            throw new Error("Simulated DB commit failure");
          },
        ),
      /Simulated DB commit failure/,
    );
    const afterFail = await sA.list(
      "SELECT * FROM enquiries WHERE w=? AND eventId=?",
      [retryEventId],
    );
    assert.equal(afterFail.length, 0);
    const retryRes = await request(app)
      .post("/intake/forms")
      .set("Authorization", "Bearer " + bindA.body.token)
      .send({ ...basePayload, eventId: retryEventId })
      .expect(201);
    assert.ok(retryRes.body.enquiryId);
  },
);
