import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import "dotenv/config";
import { randomUUID } from "node:crypto";

test(
  "M8 LinkedIn Lead Sync, QR Event capture, Approved Import manual fallback, revocation isolation and unavailable channel catalog",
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
    const { reconcileConnector } = await import("../apps/api/adapters");
    t.after(() => pool.end());

    const emailA = "m8-a-" + randomUUID() + "@example.test";
    const passA = randomUUID();
    const regA = await register(emailA, passA, "M8 Agency", "Asia/Kolkata");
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

    await postA("reps", { name: "Dev Rep" }).expect(200);

    // 1. Channel catalog clearly distinguishes fixture_verified vs unavailable integrations
    const cat = await agentA.get("/api/v1/channels/catalog").expect(200);
    assert.ok(Array.isArray(cat.body.channels));
    const li = cat.body.channels.find(
      (c: { id: string }) => c.id === "linkedin_lead_sync",
    );
    const qr = cat.body.channels.find(
      (c: { id: string }) => c.id === "qr_event",
    );
    const unavailable = cat.body.channels.filter(
      (c: { availability: string }) => c.availability === "unavailable",
    );
    assert.equal(li.availability, "fixture_verified");
    assert.equal(qr.availability, "fixture_verified");
    assert.ok(unavailable.length >= 4);
    assert.ok(
      cat.body.channels.every(
        (c: { requiredPermission: string; manualFallback: string }) =>
          Boolean(c.requiredPermission && c.manualFallback),
      ),
    );

    // 2. LinkedIn Lead Sync fixture: connect, map form, ingest, replay, revoke
    const liConn = await postA("connectors", {
      connector: "linkedin_lead_sync",
      label: "LinkedIn B2B Lead Gen",
    }).expect(200);
    await postA("connectors/forms", {
      connector: "linkedin_lead_sync",
      externalFormId: "li-b2b-form-1",
      service: "advertising",
      purpose: "consultation",
    }).expect(200);

    const liPayload = {
      leadId: "li-lead-" + randomUUID(),
      formId: "li-b2b-form-1",
      submittedAt: "2026-12-18T09:00:00Z",
      campaignId: "li-camp-55",
      marketingOptIn: false,
      answers: [
        { questionId: "email", answerValue: "libuyer-" + randomUUID() + "@example.test" },
        { questionId: "full_name", answerValue: "Ananya Verma" },
        { questionId: "company", answerValue: "Verma Systems" },
      ],
    };
    const liRes = await request(app)
      .post("/intake/linkedin-leads")
      .set("Authorization", "Bearer " + liConn.body.token)
      .send(liPayload)
      .expect(201);
    const liRow = await sA.get("enquiries", liRes.body.enquiryId);
    assert.equal(liRow.connector, "linkedin_lead_sync");
    assert.equal(liRow.utmSource, "linkedin");
    // Replay
    const liReplay = await request(app)
      .post("/intake/linkedin-leads")
      .set("Authorization", "Bearer " + liConn.body.token)
      .send(liPayload)
      .expect(200);
    assert.equal(liReplay.body.duplicate, true);

    // 3. QR Event capture fixture: connect, map campaign, ingest, replay
    const qrConn = await postA("connectors", {
      connector: "qr_event",
      label: "Ahmedabad Expo QR Booth",
    }).expect(200);
    await postA("connectors/forms", {
      connector: "qr_event",
      externalFormId: "expo-booth-2026",
      service: "design",
      purpose: "respond_to_quote",
    }).expect(200);

    const qrRes = await request(app)
      .post("/intake/qr-event")
      .set("Authorization", "Bearer " + qrConn.body.token)
      .send({
        eventId: "qr-scan-" + randomUUID(),
        qrCampaignId: "expo-booth-2026",
        scannedAt: "2026-12-18T10:00:00Z",
        venue: "Ahmedabad Trade Expo",
        contact: {
          email: "expo-" + randomUUID() + "@example.test",
          name: "Siddharth Joshi",
        },
        purpose: "respond_to_quote",
        marketingOptIn: true,
      })
      .expect(201);
    const qrRow = await sA.get("enquiries", qrRes.body.enquiryId);
    assert.equal(qrRow.connector, "qr_event");
    assert.equal(qrRow.sourceTag, "Ahmedabad Trade Expo");

    // 4. Revocation pauses ONLY linkedin_lead_sync; qr_event stays active
    const rev = await reconcileConnector(wA, "linkedin_lead_sync", async () => {
      const err = new Error("Token revoked") as Error & { status?: number };
      err.status = 401;
      throw err;
    });
    assert.equal(rev.paused, true);
    await request(app)
      .post("/intake/linkedin-leads")
      .set("Authorization", "Bearer " + liConn.body.token)
      .send({ ...liPayload, leadId: "li-after-rev-" + randomUUID() })
      .expect(503);
    await request(app)
      .post("/intake/qr-event")
      .set("Authorization", "Bearer " + qrConn.body.token)
      .send({
        eventId: "qr-still-up-" + randomUUID(),
        qrCampaignId: "expo-booth-2026",
        scannedAt: "2026-12-18T10:30:00Z",
        contact: { email: "expo2-" + randomUUID() + "@example.test" },
        purpose: "respond_to_quote",
        marketingOptIn: false,
      })
      .expect(201);

    // 5. Manual fallback: Approved Batch Import honors suppressions & idempotent replay
    const suppressedEmail = "blocked-imp-" + randomUUID() + "@example.test";
    await postA("suppressions", {
      email: suppressedEmail,
      reason: "prior_opt_out",
    }).expect(200);

    const impEvent1 = "imp-row-1-" + randomUUID();
    const impEvent2 = "imp-row-2-" + randomUUID();
    const batch = {
      sourceName: "Expo Approved CSV Fallback",
      permissionBasis: "Signed booth inquiry cards collected 2026-12-18",
      rows: [
        {
          eventId: impEvent1,
          occurredAt: "2026-12-18T11:00:00Z",
          contact: { email: "valid-imp-" + randomUUID() + "@example.test" },
          service: "video",
          purpose: "respond_to_quote",
          marketingOptIn: false,
          utmSource: "expo_csv",
        },
        {
          eventId: impEvent2,
          occurredAt: "2026-12-18T11:05:00Z",
          contact: { email: suppressedEmail },
          service: "video",
          purpose: "respond_to_quote",
          marketingOptIn: true,
          utmSource: "expo_csv",
        },
      ],
    };
    const imp1 = await postA("enquiries/import", batch).expect(200);
    assert.equal(imp1.body.imported, 1);
    assert.equal(imp1.body.declined, 1);
    assert.equal(imp1.body.duplicates, 0);

    // Replaying the same batch produces 0 new imports (2 duplicates)
    const imp2 = await postA("enquiries/import", batch).expect(200);
    assert.equal(imp2.body.imported, 0);
    assert.equal(imp2.body.duplicates, 2);
  },
);
