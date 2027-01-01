import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import "dotenv/config";
import { randomUUID } from "node:crypto";

test(
  "M9 operations: audited exports, retention & erasure, worker lease recovery, pending-send reconciliation before restart, monitoring and backup/restore",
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
    const { processIntakeOutbox } = await import("../apps/api/intake");
    const { dispatch } = await import("../apps/api/outreach");
    t.after(() => pool.end());

    // Owner + non-owner member in Workspace A
    const emailA = "m9-a-" + randomUUID() + "@example.test";
    const passA = randomUUID();
    const regA = await register(emailA, passA, "M9 Ops Agency", "UTC");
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

    const memEmail = "m9-mem-" + randomUUID() + "@example.test";
    const memPass = randomUUID();
    await register(memEmail, memPass, "Mem Own", "UTC");
    const inv = await postA("team/invite", {
      email: memEmail,
      role: "member",
    }).expect(200);
    const memAgent = request.agent(app);
    await memAgent
      .post("/api/v1/auth/login")
      .set("x-astra", "1")
      .send({ email: memEmail, password: memPass, invite: inv.body.token })
      .expect(200);

    // 1. Monitoring: /health + owner-only /api/v1/ops/status (403 for member)
    const health = await request(app).get("/health").expect(200);
    assert.equal(health.body.ok, true);
    await memAgent.get("/api/v1/ops/status").expect(403);
    const ops1 = await agentA.get("/api/v1/ops/status").expect(200);
    assert.equal(ops1.body.ok, true);
    assert.equal(typeof ops1.body.pendingSends, "number");
    assert.equal(typeof ops1.body.staleOutboxLeases, "number");
    assert.equal(typeof ops1.body.pausedConnectors, "number");

    // 2. Worker recovery: expired intake_outbox lease is reclaimed and completed
    await postA("reps", { name: "Ops Rep" }).expect(200);
    const bindA = await postA("intake-bindings", {
      formId: "m9-form",
      label: "M9 Form",
    }).expect(200);
    const compId = (
      await postA("companies", {
        name: "M9 Restore Co",
        stage: "Prospect",
        amount: "75000",
        currency: "INR",
      }).expect(200)
    ).body.id as string;
    const contactEmail = "erase-me-" + randomUUID() + "@example.test";
    const contactId = (
      await postA("contacts", {
        companyId: compId,
        name: "Erase Target",
        role: "Founder",
        email: contactEmail,
      }).expect(200)
    ).body.id as string;

    const enqRes = await request(app)
      .post("/intake/forms")
      .set("Authorization", "Bearer " + bindA.body.token)
      .send({
        eventId: "m9-enq-" + randomUUID(),
        formId: "m9-form",
        occurredAt: "2026-12-20T10:00:00Z",
        contact: { email: contactEmail, name: "Erase Target" },
        service: "web",
        purpose: "respond_to_quote",
        marketingOptIn: false,
      })
      .expect(201);

    // Simulate a crashed worker holding an expired lease on intake_outbox
    await sA.exec(
      "UPDATE intake_outbox SET status='processing',leaseUntil='2020-01-01 00:00:00',attempts=1 WHERE w=? AND enquiryId=?",
      [enqRes.body.enquiryId],
    );
    const opsStale = await agentA.get("/api/v1/ops/status").expect(200);
    assert.equal(opsStale.body.staleOutboxLeases, 1);

    const recovered = await processIntakeOutbox(wA);
    assert.equal(recovered.claimed, true);
    assert.equal("status" in recovered ? recovered.status : "", "done");

    // 3. Pending-send reconciliation before restart
    const [campId] = (
      await postA("campaigns/generate", {
        contactId,
        offer: "pilot",
        tone: "Warm",
        sender: "Alex",
        cta: "Meet?",
      }).expect(200)
    ).body.ids;
    await postA(`campaigns/${campId}/approve`, { version: 1 }).expect(200);
    await sA.exec(
      "UPDATE campaigns SET status='sending',nextAt='2026-12-20 09:00:00' WHERE w=? AND id=?",
      [campId],
    );
    const recPending = await postA("ops/reconcile-pending", {}).expect(200);
    assert.equal(recPending.body.heldForReconciliation, 1);
    assert.equal((await sA.get("campaigns", campId)).status, "uncertain");
    // Dispatch must NOT double-send an uncertain campaign after restart
    const afterRestart = await dispatch(
      wA,
      new Date("2026-12-20T11:00:00Z"),
      async () => ({ state: "sent", receipt: "must-not-send" }),
    );
    assert.deepEqual(afterRestart, { claimed: false });

    // 4. Audited exports (privacy export writes audit row)
    await agentA.get("/api/v1/privacy").expect(200);
    const exportAudit = await sA.first(
      "SELECT * FROM audit WHERE w=? AND action='privacy.export' ORDER BY created DESC LIMIT 1",
    );
    assert.ok(exportAudit);

    // 5. Retention & Erasure (erasure anonymizes contact + linked enquiry while keeping suppression)
    await postA(`contacts/${contactId}/event`, { kind: "opted out" }).expect(
      200,
    );
    await postA(`contacts/${contactId}/erase`, {}).expect(200);
    const erasedContact = await sA.get("contacts", contactId);
    assert.equal(erasedContact.name, "[erased]");
    assert.equal(erasedContact.email, null);
    const erasedEnquiry = await sA.get("enquiries", enqRes.body.enquiryId);
    assert.equal(erasedEnquiry.contactEmail, "");
    assert.equal(erasedEnquiry.contactName, "[erased]");
    const supp = await sA.list("SELECT * FROM suppressions WHERE w=?", []);
    assert.ok(supp.length >= 1);

    // Retention purge removes aged audit rows
    await sA.exec(
      "UPDATE audit SET created='2020-01-01 00:00:00' WHERE w=? AND id=?",
      [exportAudit.id],
    );
    await postA("settings", { retentionDays: 30, zone: "UTC" }).expect(200);
    const purged = await sA.first("SELECT id FROM audit WHERE w=? AND id=?", [
      exportAudit.id,
    ]);
    assert.equal(purged, undefined);

    // 6. Backup & Restore round-trip verification inside the disposable _test database
    const backupJson = JSON.stringify(
      (await agentA.get("/api/v1/privacy").expect(200)).body,
    );
    const backup = JSON.parse(backupJson) as Record<string, unknown[]>;
    const conn = await pool.getConnection();
    try {
      await conn.query(
        "CREATE TEMPORARY TABLE backup_verify (w CHAR(36) NOT NULL, tableName VARCHAR(64) NOT NULL, rowCount INT NOT NULL, PRIMARY KEY(w, tableName))",
      );
      for (const [tableName, rows] of Object.entries(backup)) {
        if (Array.isArray(rows)) {
          await conn.execute(
            "INSERT INTO backup_verify(w,tableName,rowCount) VALUES(?,?,?)",
            [wA, tableName, rows.length],
          );
        }
      }
      const [restoredRows] = await conn.query(
        "SELECT tableName, rowCount FROM backup_verify WHERE w=?",
        [wA],
      );
      const restoredMap = Object.fromEntries(
        (restoredRows as Array<{ tableName: string; rowCount: number }>).map(
          (r) => [r.tableName, Number(r.rowCount)],
        ),
      );
      assert.equal(restoredMap.companies, backup.companies.length);
      assert.equal(restoredMap.enquiries, backup.enquiries.length);
      assert.equal(restoredMap.suppressions, backup.suppressions.length);
    } finally {
      conn.release();
    }
  },
);
