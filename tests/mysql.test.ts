import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import "dotenv/config";
import { randomUUID } from "node:crypto";
test(
  "isolated MySQL CRM, queues and outreach",
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const url = process.env.TEST_DATABASE_URL!;
    assert.ok(new URL(url).pathname.endsWith("_test"));
    process.env.DATABASE_URL = url;
    process.env.NODE_ENV = "test";
    const { app } = await import("../apps/api/app");
    const { scope, pool, tx, hash, one } = await import("../apps/api/db");
    const { tick, work } = await import("../apps/api/leads");
    const { register } = await import("../apps/api/auth");
    const { dispatch, receive } = await import("../apps/api/outreach");
    const { seed } = await import("../database/seed");
    t.after(() => pool.end());
    await seed();
    const agent = request.agent(app),
      urlBase = "/api/v1/";
    const login = await agent
      .post(urlBase + "auth/demo")
      .set("x-astra", "1")
      .send({})
      .expect(200);
    const post = (path: string, data: object) =>
      agent
        .post(urlBase + path)
        .set("x-astra", "1")
        .set("x-csrf", login.body.csrf)
        .send(data);
    const me = (await agent.get(urlBase + "workspaces").expect(200)).body;
    const w = me.w,
      s = scope(w);
    const other = await one("SELECT id FROM workspaces WHERE id<>? LIMIT 1", [
      w,
    ]);
    const foreign = await scope(other.id).first(
      "SELECT id FROM reps WHERE w=? LIMIT 1",
    );
    const deal = {
      name: "Test " + randomUUID(),
      stage: "Suspect",
      amount: "12.34",
      currency: "INR",
    };
    await agent
      .post(urlBase + "companies")
      .set("x-astra", "1")
      .send(deal)
      .expect(403);
    await post("companies", { ...deal, repId: foreign.id }).expect(404);
    const id = (await post("companies", deal).expect(200)).body.id;
    const activity = "companies/" + id + "/activity";
    await post(activity, { kind: "Signature", version: 1 }).expect(200);
    await post(activity, { kind: "Reopen", version: 1 }).expect(409);
    await post(activity, { kind: "Undo", version: 2 }).expect(200);
    assert.equal((await s.get("companies", id)).status, "active");
    const email = randomUUID() + "@example.test",
      pass = randomUUID();
    await register(email, pass, "Member trial", "UTC");
    const invite = await post("team/invite", { email, role: "member" }).expect(
      200,
    );
    const member = request.agent(app),
      loginMember = await member
        .post(urlBase + "auth/login")
        .set("x-astra", "1")
        .send({ email, password: pass, invite: invite.body.token })
        .expect(200);
    await member
      .post(urlBase + "companies")
      .set("x-astra", "1")
      .set("x-csrf", loginMember.body.csrf)
      .send(deal)
      .expect(403);
    await member
      .post(urlBase + "auth/login")
      .set("x-astra", "1")
      .send({ email, password: pass, invite: invite.body.token })
      .expect(400);
    const token = randomUUID();
    process.env.MACHINE_KEYS = JSON.stringify([
      { workspace: w, scope: "search", digest: hash(token) },
    ]);
    await request(app)
      .post("/outreach/tick")
      .set("Authorization", "Bearer " + token)
      .expect(401);
    const at = new Date("2030-01-01T12:00:00Z");
    at.setDate(
      at.getDate() +
        Number((await s.first("SELECT COUNT(*) n FROM runs WHERE w=?")).n),
    );
    const runs = await Promise.all([tick(w, at), tick(w, at)]);
    assert.equal(runs.filter((r) => r.queued).length, 1);
    await s.exec(
      "UPDATE jobs SET status='running',leaseUntil='2020-01-01' WHERE w=? AND status='queued'",
    );
    await work(w);
    assert.equal(
      (await s.get("runs", runs.find((r) => r.queued)!.runId!)).status,
      "complete",
    );
    const { fixture } = await import("../apps/api/ai");
    const { ingest } = await import("../apps/api/leads");
    const key = await tx((db) =>
      ingest(
        scope(w, db),
        runs.find((r) => r.queued)!.runId!,
        { autoAdd: false },
        fixture(
          "Atlas" +
            randomUUID().replace(/[^a-z]/g, "") +
            randomUUID().replace(/[^a-z]/g, ""),
        ),
        "https://directory.example",
      ),
    );
    const companyId = (
      await post("leads/" + key + "/promote", { version: 1 }).expect(200)
    ).body.id;
    await post("leads/" + key + "/promote", { version: 1 }).expect(409);
    const contacts = await s.list(
      "SELECT * FROM contacts WHERE w=? AND companyId=?",
      [companyId],
    );
    assert.equal(contacts.length, 3);
    assert.equal(
      (
        await s.list("SELECT * FROM facts WHERE w=? AND companyId=?", [
          companyId,
        ])
      ).length,
      8,
    );
    for (const [index, c] of contacts.entries()) {
      await s.update("contacts", c.id, {
        verified: 1,
        linkedin: "https://www.linkedin.com/in/example-" + c.id,
      });
      const result = await post("campaigns/generate", {
        contactId: c.id,
        offer: "A pilot",
        tone: "Warm",
        sender: "Alex",
        cta: "Meet?",
      }).expect(200);
      const [campaign, linked] = result.body.ids;
      await post("campaigns/" + campaign + "/approve", { version: 1 }).expect(
        200,
      );
      await post("campaigns/" + linked + "/approve", { version: 1 }).expect(
        200,
      );
      const seq = await s.list(
        "SELECT subject,body FROM steps WHERE w=? AND campaignId=? ORDER BY position",
        [linked],
      );
      await post("campaigns/" + linked + "/edit", {
        version: 2,
        steps: seq,
      }).expect(200);
      assert.equal((await s.get("campaigns", linked)).status, "draft");
      await s.exec(
        "UPDATE campaigns SET status='scheduled',nextAt='2020-01-01' WHERE w=? AND id=?",
        [campaign],
      );
      const states = ["failed", "uncertain", "sent"] as const;
      const deliveries = await Promise.all(
        [0, 1].map(() =>
          dispatch(w, at, async () => ({
            state: states[index],
            receipt: "test-receipt",
          })),
        ),
      );
      assert.equal(deliveries.filter((x) => x.claimed).length, 1);
      const current = await s.get("campaigns", campaign);
      assert.equal(current.status, index === 2 ? "scheduled" : states[index]);
      if (index === 2) assert.equal(+current.nextAt - +at, 3 * 86400000);
      const kind = index === 0 ? "replied" : "opted out";
      const event = { eventKey: randomUUID(), kind, contactId: c.id } as const;
      await receive(w, event);
      assert.deepEqual(await receive(w, event), { duplicate: true });
      for (const k of [campaign, linked])
        assert.equal((await s.get("campaigns", k)).status, kind);
    }
    await post("auth/logout", {}).expect(200);
    await agent.get(urlBase + "dashboard").expect(401);
  },
);
