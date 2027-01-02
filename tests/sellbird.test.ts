import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import "dotenv/config";
import { randomUUID } from "node:crypto";

test("Sellbird HMAC-SHA256 signature verification unit checks", async () => {
  const { signSellbirdPayload, verifySellbirdSignature } =
    await import("../apps/api/sellbird");
  const sec = "test-sellbird-secret-32-chars-min";
  const body = JSON.stringify({ id: "evt_1", type: "test.ping", data: {} });
  const now = 1_767_225_600;

  const valid = signSellbirdPayload(sec, body, now);
  assert.equal(verifySellbirdSignature(sec, body, valid, now + 10).ok, true);

  // Tampered payload fails
  assert.equal(
    verifySellbirdSignature(sec, body + " ", valid, now + 10).ok,
    false,
  );

  // Expired timestamp (> 5 minutes) fails
  assert.equal(verifySellbirdSignature(sec, body, valid, now + 301).ok, false);

  // Missing header or secret fails
  assert.equal(verifySellbirdSignature(sec, body, undefined, now).ok, false);
  assert.equal(verifySellbirdSignature("", body, valid, now).ok, false);
});

test(
  "Sellbird webhook data feed, idempotency, skills CRUD and workspace isolation",
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const url = process.env.TEST_DATABASE_URL!;
    assert.ok(new URL(url).pathname.endsWith("_test"));
    process.env.DATABASE_URL = url;
    process.env.NODE_ENV = "test";
    process.env.TRUST_PROXY = "1";
    const webhookSecret = "sellbird-test-secret-" + randomUUID();
    process.env.SELLBIRD_WEBHOOK_SECRET = webhookSecret;
    process.env.N8N_SELLBIRD_KEYS = "[]";

    const { app } = await import("../apps/api/app");
    const { pool } = await import("../apps/api/db");
    const { register } = await import("../apps/api/auth");
    const { signSellbirdPayload } = await import("../apps/api/sellbird");
    t.after(() => pool.end());

    // Workspace A
    const emailA = "sb-a-" + randomUUID() + "@example.test";
    const passA = randomUUID();
    const regA = await register(emailA, passA, "Agency A", "UTC");
    const wA = regA.w;
    const agentA = request.agent(app);
    const loginA = await agentA
      .post("/api/v1/auth/login")
      .set("x-astra", "1")
      .send({ email: emailA, password: passA })
      .expect(200);

    // Workspace B
    const emailB = "sb-b-" + randomUUID() + "@example.test";
    const passB = randomUUID();
    await register(emailB, passB, "Agency B", "UTC");
    const agentB = request.agent(app);
    const loginB = await agentB
      .post("/api/v1/auth/login")
      .set("x-astra", "1")
      .send({ email: emailB, password: passB })
      .expect(200);

    // 1. Dashboard seeds 7 default skills
    const dashA1 = await agentA.get("/api/v1/sellbird/dashboard").expect(200);
    assert.equal(dashA1.body.skills.length, 7);
    assert.equal(dashA1.body.summary.activeSkills, 7);
    assert.equal(dashA1.body.webhookPath, `/intake/sellbird/${wA}`);
    assert.equal(dashA1.body.webhookConfigured, true);

    // 2. Edit a skill with version check & verify cross-workspace isolation
    const firstSkill = dashA1.body.skills[0];
    const updatedSkill = await agentA
      .put(`/api/v1/sellbird/skills/${firstSkill.id}`)
      .set("x-astra", "1")
      .set("x-csrf", loginA.body.csrf)
      .send({
        title: "CI360 Custom Email Playbook",
        body: "# Custom Playbook\n\nKeep first emails under 65 words with one observation.",
        active: true,
        version: firstSkill.version,
      })
      .expect(200);
    assert.equal(updatedSkill.body.title, "CI360 Custom Email Playbook");
    assert.equal(updatedSkill.body.version, firstSkill.version + 1);

    // Stale version rejected with 409
    await agentA
      .put(`/api/v1/sellbird/skills/${firstSkill.id}`)
      .set("x-astra", "1")
      .set("x-csrf", loginA.body.csrf)
      .send({
        title: "Stale edit",
        version: firstSkill.version,
      })
      .expect(409);

    // Workspace B cannot edit Workspace A's skill
    await agentB
      .put(`/api/v1/sellbird/skills/${firstSkill.id}`)
      .set("x-astra", "1")
      .set("x-csrf", loginB.body.csrf)
      .send({
        title: "Cross tenant attempt",
        version: updatedSkill.body.version,
      })
      .expect(404);

    // Create custom skill
    const customSkill = await agentA
      .post("/api/v1/sellbird/skills")
      .set("x-astra", "1")
      .set("x-csrf", loginA.body.csrf)
      .send({
        slug: "agency-retainer-pitch",
        title: "Retainer Conversion Guide",
        category: "offer_strategy",
        agentScope: "writer,handler",
        body: "# Retainer Guide\n\nMove from discovery audit to monthly performance retainer.",
      })
      .expect(201);
    assert.equal(customSkill.body.slug, "agency-retainer-pitch");

    // 3. Signed webhook intake helper
    const sendSigned = (payload: object, deliveryId: string, tsOffset = 0) => {
      const raw = JSON.stringify(payload);
      const ts = Math.floor(Date.now() / 1000) + tsOffset;
      const sig = signSellbirdPayload(webhookSecret, raw, ts);
      return request(app)
        .post(`/intake/sellbird/${wA}`)
        .set("Content-Type", "application/json")
        .set("Sellbird-Delivery", deliveryId)
        .set("Sellbird-Signature", sig)
        .send(raw);
    };

    // Invalid signature rejected
    await request(app)
      .post(`/intake/sellbird/${wA}`)
      .set("Content-Type", "application/json")
      .set("Sellbird-Signature", "t=1700000000,v1=" + "0".repeat(64))
      .send({ id: "evt_bad", type: "test.ping", data: {} })
      .expect(401);

    // Expired signature rejected
    await sendSigned(
      { id: "evt_old", type: "test.ping", data: {} },
      "del_old",
      -600,
    ).expect(401);

    // Valid test.ping
    const ping = await sendSigned(
      { id: "evt_ping_1", type: "test.ping", data: { message: "hello" } },
      "del_ping_1",
    ).expect(201);
    assert.equal(ping.body.pong, true);

    // Valid lead.created -> creates feed event AND links CRM enquiry
    const leadPayload = {
      id: "evt_lead_1",
      type: "lead.created",
      created_at: new Date().toISOString(),
      data: {
        person: {
          email: "priya.verma@acme-growth.test",
          name: "Priya Verma",
          company: "Acme Growth Studio",
          stage: "Prospect",
          source: "sellbird",
        },
        found_via: "Hiring marketing lead",
      },
    };
    const leadRes = await sendSigned(leadPayload, "del_lead_1").expect(201);
    assert.equal(leadRes.body.duplicate, false);
    assert.ok(leadRes.body.enquiryId, "lead.created should create CRM enquiry");

    // Duplicate delivery returns 200 duplicate: true
    const dupRes = await sendSigned(leadPayload, "del_lead_1").expect(200);
    assert.equal(dupRes.body.duplicate, true);
    assert.equal(dupRes.body.eventId, leadRes.body.eventId);

    // Valid reply.received & meeting.booked
    await sendSigned(
      {
        id: "evt_reply_1",
        type: "reply.received",
        data: {
          person: {
            email: "priya.verma@acme-growth.test",
            name: "Priya Verma",
            company: "Acme Growth Studio",
          },
          intent: "interested",
          text: "Let us schedule a 15 minute walkthrough this week.",
          needs_you: true,
        },
      },
      "del_reply_1",
    ).expect(201);

    await sendSigned(
      {
        id: "evt_mtg_1",
        type: "meeting.booked",
        data: {
          person: {
            email: "priya.verma@acme-growth.test",
            name: "Priya Verma",
            company: "Acme Growth Studio",
          },
          meeting: {
            starts_at: new Date(Date.now() + 86_400_000).toISOString(),
          },
          emails_cancelled: 2,
        },
      },
      "del_mtg_1",
    ).expect(201);

    // 4. Simulate event from Dashboard UI endpoint
    await agentA
      .post("/api/v1/sellbird/feed/simulate")
      .set("x-astra", "1")
      .set("x-csrf", loginA.body.csrf)
      .send({ type: "stage.changed", companyName: "Acme Growth Studio" })
      .expect(201);

    // 4b. Team follow-up logging clears needsReview, logs enquiry_history, and enforces isolation
    const fuRes = await agentA
      .post(`/api/v1/sellbird/feed/${leadRes.body.eventId}/followup`)
      .set("x-astra", "1")
      .set("x-csrf", loginA.body.csrf)
      .send({
        channel: "whatsapp",
        outcome: "Shared Ahmedabad portfolio & quote deck on WhatsApp",
        nextFollowUp: "2027-01-05",
      })
      .expect(201);
    assert.equal(fuRes.body.ok, true);
    assert.equal(fuRes.body.enquiryId, leadRes.body.enquiryId);

    // Cross-workspace follow-up rejected
    await agentB
      .post(`/api/v1/sellbird/feed/${leadRes.body.eventId}/followup`)
      .set("x-astra", "1")
      .set("x-csrf", loginB.body.csrf)
      .send({ channel: "call", outcome: "Unauthorized cross-tenant update" })
      .expect(404);

    // 5. Verify Workspace A dashboard summary & Workspace B isolation
    const dashA2 = await agentA.get("/api/v1/sellbird/dashboard").expect(200);
    assert.equal(dashA2.body.summary.totalSkills, 8);
    assert.equal(dashA2.body.summary.totalEvents, 6);
    assert.equal(dashA2.body.summary.leadsFromFeed, 1);
    assert.equal(dashA2.body.summary.repliesNeedingReview, 1);
    assert.equal(dashA2.body.summary.meetingsBooked, 1);

    const dashB = await agentB.get("/api/v1/sellbird/dashboard").expect(200);
    assert.equal(dashB.body.summary.totalEvents, 0);
    assert.equal(dashB.body.feed.length, 0);

    // The n8n button needs both the workspace header and proof of local intake.
    const token = randomUUID();
    const { createServer } = await import("node:http");
    let simulateFalseSuccess = true;
    const relay = createServer(async (req, res) => {
      if (
        req.url !== "/prefix/webhook/ci360-sellbird-feed-" + wA ||
        req.headers["x-sellbird-key"] !== token
      ) {
        res.writeHead(403).end();
        return;
      }
      let raw = "";
      for await (const chunk of req) raw += chunk;
      res.setHeader("Content-Type", "application/json");
      if (simulateFalseSuccess) {
        res.end(
          JSON.stringify({
            ok: true,
            duplicate: false,
            type: "test.ping",
            eventId: randomUUID(),
          }),
        );
        return;
      }
      const reply = await sendSigned(JSON.parse(raw), JSON.parse(raw).id);
      res.writeHead(reply.status).end(JSON.stringify(reply.body));
    });
    await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
    t.after(() => {
      relay.close();
    });
    const address = relay.address();
    assert.ok(address && typeof address === "object");
    process.env.N8N_INTERNAL_URL =
      "http://127.0.0.1:" + address.port + "/prefix/";
    process.env.N8N_SELLBIRD_KEYS = JSON.stringify([
      { workspace: wA, token, secret: webhookSecret },
    ]);
    const trigger = "/api/v1/sellbird/feed/trigger-n8n";
    const pingViaN8n = () =>
      agentA
        .post(trigger)
        .set("x-astra", "1")
        .set("x-csrf", loginA.body.csrf)
        .send({ type: "test.ping" });
    await agentB
      .post(trigger)
      .set("x-astra", "1")
      .set("x-csrf", loginB.body.csrf)
      .send({ type: "test.ping" })
      .expect(503);
    await pingViaN8n().expect(502);
    simulateFalseSuccess = false;
    const approved = await pingViaN8n().expect(201);
    assert.equal(approved.body.result.type, "test.ping");
    assert.equal(approved.body.result.duplicate, false);
  },
);
