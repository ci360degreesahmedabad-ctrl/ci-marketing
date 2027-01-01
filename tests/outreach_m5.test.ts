import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import "dotenv/config";
import { randomUUID } from "node:crypto";

test(
  "M5 WhatsApp business outreach, draft versioning, quiet hours, concurrent claims, uncertain reconciliation, repeat receipts, bounce/reply/objection and calendar rescheduling",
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
    const { dispatch, receive } = await import("../apps/api/outreach");
    t.after(() => pool.end());

    const emailA = "m5-a-" + randomUUID() + "@example.test";
    const passA = randomUUID();
    const regA = await register(emailA, passA, "M5 Outreach Agency", "UTC");
    const wA = regA.w;
    const sA = scope(wA);
    const agentA = request.agent(app);
    const loginA = await agentA
      .post("/api/v1/auth/login")
      .set("x-astra", "1")
      .send({ email: emailA, password: passA })
      .expect(200);
    const reqA = (method: "post" | "patch", path: string, data: object) =>
      agentA[method]("/api/v1/" + path)
        .set("x-astra", "1")
        .set("x-csrf", loginA.body.csrf)
        .send(data);

    const compId = (
      await reqA("post", "companies", {
        name: "M5 Client Co " + randomUUID(),
        stage: "Approach",
        amount: "50000",
        currency: "INR",
      }).expect(200)
    ).body.id;

    const makeContact = async (tag: string) =>
      (
        await reqA("post", "contacts", {
          companyId: compId,
          name: "Contact " + tag,
          role: "Director",
          email: `${tag}-${randomUUID()}@example.test`,
          phone: "+9198" + Math.floor(10000000 + Math.random() * 89999999),
          linkedin:
            "https://www.linkedin.com/in/m5-" + randomUUID().slice(0, 8),
        }).expect(200)
      ).body.id as string;

    const c1 = await makeContact("wa");
    const c2 = await makeContact("bounce");
    const c3 = await makeContact("reply");
    const c4 = await makeContact("cancel");

    // 1. Create eligible WhatsApp Business sequence + versioned draft edit & approval
    const waDraft = await reqA("post", "campaigns/whatsapp", {
      contactId: c1,
      sender: "CI360 Business",
      offer: "a 15-min audit",
      cta: "Reply YES to book or STOP to opt out",
      tone: "Helpful",
    }).expect(200);
    const waId = waDraft.body.id as string;

    const consent = async (
      id: string,
      channel: "email" | "whatsapp",
      status = "granted",
    ) => {
      const c = await sA.get("contacts", id);
      await reqA("post", "contacts/" + id + "/marketing-consent", {
        channel,
        status,
        recipient: channel === "email" ? c.email : c.phone,
        evidenceRef: "fixture-2026",
      }).expect(200);
    };
    await reqA("post", "campaigns/" + waId + "/approve", { version: 1 }).expect(
      409,
    );
    await consent(c1, "email");
    await reqA("post", "campaigns/" + waId + "/approve", { version: 1 }).expect(
      409,
    );
    await consent(c1, "whatsapp");
    await consent(c4, "email");
    // Approve v1 -> Edit invalidates approval and creates v2 -> Re-approve v2
    await reqA("post", `campaigns/${waId}/approve`, { version: 1 }).expect(200);
    const steps = await sA.list(
      "SELECT subject,body FROM steps WHERE w=? AND campaignId=? ORDER BY position",
      [waId],
    );
    await reqA("post", `campaigns/${waId}/edit`, {
      version: 2,
      steps: steps.map((st, i) => ({
        subject: st.subject || "",
        body: i === 0 ? st.body + " (v2 edit)" : st.body,
      })),
    }).expect(200);
    assert.equal((await sA.get("campaigns", waId)).status, "draft");
    await reqA("post", `campaigns/${waId}/approve`, { version: 3 }).expect(200);

    const versionsRes = await agentA
      .get(`/api/v1/campaigns/${waId}/versions`)
      .expect(200);
    assert.ok(versionsRes.body.drafts.length >= 2);
    assert.ok(versionsRes.body.approvals.length >= 2);

    // Schedule WhatsApp campaign for dispatch testing
    await sA.exec(
      "UPDATE campaigns SET status='scheduled',nextAt='2026-12-10 08:00:00' WHERE w=? AND id=?",
      [waId],
    );

    // 2. Quiet hours check: 06:00Z (outside 09:00-18:00 UTC) claims nothing!
    const quiet = await dispatch(
      wA,
      new Date("2026-12-10T06:00:00Z"),
      async () => ({ state: "sent", receipt: "should-not-run" }),
    );
    assert.deepEqual(quiet, { claimed: false });

    // 3. Concurrent queue claims during business hours + uncertain delivery held for reconciliation
    const bizTime = new Date("2026-12-10T11:00:00Z");
    const [d1, d2] = await Promise.all([
      dispatch(wA, bizTime, async () => ({ state: "uncertain" })),
      dispatch(wA, bizTime, async () => ({ state: "uncertain" })),
    ]);
    assert.equal([d1, d2].filter((x) => x?.claimed).length, 1);
    assert.equal((await sA.get("campaigns", waId)).status, "uncertain");

    // Second dispatch must NOT auto-retry an uncertain send
    const retryUncertain = await dispatch(wA, bizTime, async () => ({
      state: "sent",
      receipt: "illegal-retry",
    }));
    assert.deepEqual(retryUncertain, { claimed: false });

    // 4. Reconcile uncertain delivery via delivered receipt + repeat receipt idempotency
    const attempt = await sA.first(
      "SELECT * FROM attempts WHERE w=? AND campaignId=? ORDER BY created DESC LIMIT 1",
      [waId],
    );
    const receiptKey = "wa-rcpt-" + randomUUID();
    const rec1 = await receive(wA, {
      eventKey: receiptKey,
      contactId: c1,
      kind: "delivered",
      attemptId: attempt.id,
      receipt: "wamid.12345",
    });
    assert.deepEqual(rec1, { accepted: true });
    assert.equal((await sA.get("campaigns", waId)).sent, 1);
    assert.equal((await sA.get("campaigns", waId)).status, "scheduled");
    // Repeat receipt -> duplicate, sent stays 1
    const rec2 = await receive(wA, {
      eventKey: receiptKey,
      contactId: c1,
      kind: "delivered",
      attemptId: attempt.id,
      receipt: "wamid.12345",
    });
    assert.deepEqual(rec2, { duplicate: true });
    assert.equal((await sA.get("campaigns", waId)).sent, 1);

    // 5. Objection (opted out) stops WhatsApp campaign & suppresses phone/email
    await receive(wA, {
      eventKey: "optout-" + randomUUID(),
      contactId: c1,
      kind: "opted out",
    });
    assert.equal((await sA.get("campaigns", waId)).status, "opted out");

    // 6. Bounce, Reply, and Cancellation
    const [bCamp] = (
      await reqA("post", "campaigns/generate", {
        contactId: c2,
        offer: "audit",
        tone: "Warm",
        sender: "Alex",
        cta: "Call?",
      }).expect(200)
    ).body.ids;
    await receive(wA, {
      eventKey: "bounce-" + randomUUID(),
      contactId: c2,
      kind: "bounced",
    });
    assert.equal((await sA.get("campaigns", bCamp)).status, "failed");

    const [rCamp] = (
      await reqA("post", "campaigns/generate", {
        contactId: c3,
        offer: "audit",
        tone: "Warm",
        sender: "Alex",
        cta: "Call?",
      }).expect(200)
    ).body.ids;
    await receive(wA, {
      eventKey: "reply-" + randomUUID(),
      contactId: c3,
      kind: "replied",
    });
    assert.equal((await sA.get("campaigns", rCamp)).status, "replied");

    const [cCamp] = (
      await reqA("post", "campaigns/generate", {
        contactId: c4,
        offer: "audit",
        tone: "Warm",
        sender: "Alex",
        cta: "Call?",
      }).expect(200)
    ).body.ids;
    await reqA("post", `campaigns/${cCamp}/approve`, { version: 1 }).expect(
      200,
    );
    await reqA("post", `campaigns/${cCamp}/stop`, { version: 2 }).expect(200);
    assert.equal((await sA.get("campaigns", cCamp)).status, "stopped");

    // Re-check a previously approved step, even if a stale scheduler requeues it.
    const later = (
      await reqA("post", "campaigns/generate", {
        contactId: c4,
        offer: "pilot",
        tone: "Warm",
        sender: "Alex",
        cta: "Call?",
      }).expect(200)
    ).body.ids[0];
    await reqA("post", "campaigns/" + later + "/approve", {
      version: 1,
    }).expect(200);
    await consent(c4, "email", "withdrawn");
    assert.equal((await sA.get("campaigns", later)).status, "stopped");
    await sA.exec(
      "UPDATE campaigns SET status='scheduled',nextAt='2020-01-01' WHERE w=? AND id=?",
      [later],
    );
    let sends = 0;
    await dispatch(wA, bizTime, async () => {
      sends++;
      return { state: "sent", receipt: "unexpected" };
    });
    assert.equal(sends, 0);
    assert.equal((await sA.get("campaigns", later)).status, "stopped");

    // 7. Calendar booking, idempotent bookingId, reschedule, and cancel
    const bookingId = "cal-evt-" + randomUUID();
    const appt1 = await reqA("post", "appointments", {
      bookingId,
      contactId: c3,
      title: "Discovery Call",
      scheduledAt: "2026-12-15T10:00:00Z",
      zone: "Asia/Kolkata",
    }).expect(200);
    assert.ok(appt1.body.id);
    // Repeat bookingId is idempotent
    const apptDup = await reqA("post", "appointments", {
      bookingId,
      contactId: c3,
      title: "Discovery Call",
      scheduledAt: "2026-12-15T10:00:00Z",
      zone: "Asia/Kolkata",
    }).expect(200);
    assert.equal(apptDup.body.duplicate, true);
    assert.equal(apptDup.body.id, appt1.body.id);

    // Reschedule
    await reqA("patch", `appointments/${appt1.body.id}/reschedule`, {
      scheduledAt: "2026-12-16T11:30:00Z",
      zone: "Asia/Kolkata",
      version: 1,
    }).expect(200);
    const afterResched = await sA.get("appointments", appt1.body.id);
    assert.equal(afterResched.status, "rescheduled");
    assert.equal(afterResched.rescheduleCount, 1);

    // Cancel
    await reqA("post", `appointments/${appt1.body.id}/cancel`, {
      version: 2,
    }).expect(200);
    assert.equal(
      (await sA.get("appointments", appt1.body.id)).status,
      "cancelled",
    );
  },
);
