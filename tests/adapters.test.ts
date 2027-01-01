import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import "dotenv/config";
import { randomUUID } from "node:crypto";

test(
  "M3 Google Ads, Meta Lead Ads, tagged website adapters, reconciliation and revoked-token isolation",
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

    const emailA = "m3-a-" + randomUUID() + "@example.test";
    const passA = randomUUID();
    const regA = await register(emailA, passA, "M3 Agency", "Asia/Kolkata");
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

    await postA("reps", { name: "Priya Rep" }).expect(200);

    // Connect all 3 independent adapters
    const gConn = await postA("connectors", {
      connector: "google_ads",
      label: "Google Ads Search Forms",
    }).expect(200);
    const mConn = await postA("connectors", {
      connector: "meta_lead_ads",
      label: "Meta IG/FB Lead Ads",
    }).expect(200);
    const wConn = await postA("connectors", {
      connector: "tagged_website",
      label: "UTM Landing Pages",
    }).expect(200);

    // Map provider forms
    await postA("connectors/forms", {
      connector: "google_ads",
      externalFormId: "gads-form-101",
      service: "ppc-management",
      purpose: "respond_to_quote",
    }).expect(200);
    await postA("connectors/forms", {
      connector: "meta_lead_ads",
      externalFormId: "meta-form-202",
      service: "social-media",
      purpose: "consultation",
    }).expect(200);
    await postA("connectors/forms", {
      connector: "tagged_website",
      externalFormId: "landing-seo-303",
      service: "seo",
      purpose: "respond_to_quote",
    }).expect(200);

    // 1. Google Ads fixture: auth, intake, replay, quarantine, unmapped form
    const gLead1 = {
      lead_id: "gads-lead-" + randomUUID(),
      form_id: "gads-form-101",
      occurred_at: "2026-12-10T10:00:00Z",
      gcl_id: "gclid-abc-123",
      campaign_id: "camp-search-9",
      marketing_opt_in: false,
      user_column_data: [
        { column_id: "EMAIL", string_value: "gbuyer-" + randomUUID() + "@example.test" },
        { column_id: "FULL_NAME", string_value: "Rohan Mehta" },
        { column_id: "PHONE_NUMBER", string_value: "+919800000001" },
        { column_id: "COMPANY_NAME", string_value: "Mehta Textiles" },
      ],
    };
    await request(app)
      .post("/intake/google-ads")
      .set("Authorization", "Bearer " + "x".repeat(64))
      .send(gLead1)
      .expect(401);
    await request(app)
      .post("/intake/google-ads")
      .set("Authorization", "Bearer " + gConn.body.token)
      .send({ ...gLead1, form_id: "unmapped-form" })
      .expect(404);
    const gRes1 = await request(app)
      .post("/intake/google-ads")
      .set("Authorization", "Bearer " + gConn.body.token)
      .send(gLead1)
      .expect(201);
    const gRow = await sA.get("enquiries", gRes1.body.enquiryId);
    assert.equal(gRow.connector, "google_ads");
    assert.equal(gRow.service, "ppc-management");
    assert.equal(gRow.sourceTag, "gclid-abc-123");
    assert.equal(gRow.utmCampaign, "camp-search-9");
    // Replay
    const gReplay = await request(app)
      .post("/intake/google-ads")
      .set("Authorization", "Bearer " + gConn.body.token)
      .send(gLead1)
      .expect(200);
    assert.equal(gReplay.body.duplicate, true);
    assert.equal(gReplay.body.enquiryId, gRes1.body.enquiryId);
    // Quarantine on conflict
    await request(app)
      .post("/intake/google-ads")
      .set("Authorization", "Bearer " + gConn.body.token)
      .send({
        ...gLead1,
        user_column_data: [
          { column_id: "EMAIL", string_value: "tampered@example.test" },
        ],
      })
      .expect(409);

    // 2. Meta Lead Ads (Instagram) fixture: intake, replay, quarantine
    const mLead1 = {
      leadgen_id: "meta-lead-" + randomUUID(),
      form_id: "meta-form-202",
      platform: "instagram",
      created_time: "2026-12-10T10:15:00Z",
      campaign_id: "ig-reel-77",
      marketing_opt_in: true,
      field_data: [
        { name: "email", values: ["igbuyer-" + randomUUID() + "@example.test"] },
        { name: "full_name", values: ["Neha Shah"] },
      ],
    };
    const mRes1 = await request(app)
      .post("/intake/meta-leads")
      .set("Authorization", "Bearer " + mConn.body.token)
      .send(mLead1)
      .expect(201);
    const mRow = await sA.get("enquiries", mRes1.body.enquiryId);
    assert.equal(mRow.connector, "meta_lead_ads");
    assert.equal(mRow.utmSource, "instagram");
    assert.equal(mRow.utmCampaign, "ig-reel-77");
    await request(app)
      .post("/intake/meta-leads")
      .set("Authorization", "Bearer " + mConn.body.token)
      .send(mLead1)
      .expect(200);

    // 3. Tagged website enquiry mapped separately from ad platforms
    const webRes = await request(app)
      .post("/intake/website-tagged")
      .set("Authorization", "Bearer " + wConn.body.token)
      .send({
        eventId: "web-tag-" + randomUUID(),
        formId: "landing-seo-303",
        occurredAt: "2026-12-10T10:30:00Z",
        contact: { email: "web-" + randomUUID() + "@example.test" },
        service: "seo",
        purpose: "respond_to_quote",
        marketingOptIn: false,
        utmSource: "google",
        utmMedium: "cpc",
        utmCampaign: "brand-q4",
        sourceTag: "landing-hero-cta",
      })
      .expect(201);
    const webRow = await sA.get("enquiries", webRes.body.enquiryId);
    assert.equal(webRow.connector, "tagged_website");
    assert.equal(webRow.utmSource, "google");
    assert.equal(webRow.utmMedium, "cpc");
    assert.equal(webRow.sourceTag, "landing-hero-cta");

    // 4. Cursor-based reconciliation recovers a missing Google Ads event ONCE
    const gLeadMissing = {
      lead_id: "gads-missed-" + randomUUID(),
      form_id: "gads-form-101",
      occurred_at: "2026-12-10T10:45:00Z",
      campaign_id: "camp-search-9",
      marketing_opt_in: false,
      user_column_data: [
        { column_id: "EMAIL", string_value: "missed-" + randomUUID() + "@example.test" },
      ],
    };
    const rec1 = await reconcileConnector(wA, "google_ads", async () => ({
      items: [gLead1, gLeadMissing],
      nextCursor: "cursor-2026-12-10T11:00:00Z",
    }));
    assert.equal(rec1.recovered, 1);
    assert.equal(rec1.duplicates, 1);
    assert.equal(rec1.nextCursor, "cursor-2026-12-10T11:00:00Z");

    // Running reconciliation again with the same batch recovers 0
    const rec2 = await reconcileConnector(wA, "google_ads", async (cursor) => {
      assert.equal(cursor, "cursor-2026-12-10T11:00:00Z");
      return {
        items: [gLead1, gLeadMissing],
        nextCursor: "cursor-2026-12-10T11:15:00Z",
      };
    });
    assert.equal(rec2.recovered, 0);
    assert.equal(rec2.duplicates, 2);

    // 5. Revoked token pauses ONLY its connector (meta_lead_ads); google_ads stays active!
    const revokedRec = await reconcileConnector(wA, "meta_lead_ads", async () => {
      const err = new Error("OAuth token revoked") as Error & {
        status?: number;
        code?: string;
      };
      err.status = 401;
      err.code = "TOKEN_REVOKED";
      throw err;
    });
    assert.equal(revokedRec.paused, true);

    // Meta webhook now returns 503 because its connector is paused_auth
    await request(app)
      .post("/intake/meta-leads")
      .set("Authorization", "Bearer " + mConn.body.token)
      .send({ ...mLead1, leadgen_id: "meta-after-revoke-" + randomUUID() })
      .expect(503);

    // Google Ads connector is still active and accepts new leads cleanly
    await request(app)
      .post("/intake/google-ads")
      .set("Authorization", "Bearer " + gConn.body.token)
      .send({ ...gLead1, lead_id: "gads-still-alive-" + randomUUID() })
      .expect(201);

    // Health status visible via /api/v1/connectors (never exposes secretHash)
    const health = await agentA.get("/api/v1/connectors").expect(200);
    const metaHealth = health.body.connectors.find(
      (c: { connector: string }) => c.connector === "meta_lead_ads",
    );
    const googleHealth = health.body.connectors.find(
      (c: { connector: string }) => c.connector === "google_ads",
    );
    assert.equal(metaHealth.status, "paused_auth");
    assert.equal(googleHealth.status, "active");
    assert.equal(googleHealth.lastCursor, "cursor-2026-12-10T11:15:00Z");
    assert.ok(
      health.body.connectors.every(
        (c: Record<string, unknown>) => !c.secretHash && !c.token,
      ),
    );
  },
);
