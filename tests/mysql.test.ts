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
    process.env.TRUST_PROXY = "1";
    const { app } = await import("../apps/api/app");
    const { scope, pool, tx, hash, one, Problem } =
      await import("../apps/api/db");
    const { tick, work } = await import("../apps/api/leads");
    const { register } = await import("../apps/api/auth");
    const { dispatch } = await import("../apps/api/outreach");
    const { seed } = await import("../database/seed");
    t.after(() => pool.end());
    await seed();
    // Consent, suppression and queue state must never leak across suite runs.
    const ownerEmail = randomUUID() + "@example.test";
    const ownerPassword = randomUUID();
    await register(ownerEmail, ownerPassword, "Queue isolation", "UTC");
    const agent = request.agent(app),
      urlBase = "/api/v1/";
    const login = await agent
      .post(urlBase + "auth/login")
      .set("x-astra", "1")
      .send({ email: ownerEmail, password: ownerPassword })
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
    const ruleId = await s.add("rules", {
      brief: "Find manufacturing companies",
      zone: "UTC",
      startAt: "09:00",
      enabled: 1,
    });
    await s.add("sources", {
      ruleId,
      url: "https://directory.example/exhibitors",
    });
    const other = await one(
      "SELECT id FROM workspaces WHERE id<>? AND demo=1 LIMIT 1",
      [w],
    );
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
    // Revoked members lose access at once and can be invited back.
    const signIn = (data: object) =>
      member
        .post(urlBase + "auth/login")
        .set("x-astra", "1")
        .send(data);
    const team = (await agent.get(urlBase + "team").expect(200)).body.members;
    const memberId = team.find((m: { email: string }) => m.email === email).id;
    await member.get(urlBase + "contacts").expect(200);
    await post("team/" + memberId + "/revoke", { invite: false }).expect(200);
    await member.get(urlBase + "contacts").expect(401);
    const rejoin = await post("team/invite", { email, role: "editor" }).expect(
      200,
    );
    await signIn({ email, password: pass, invite: rejoin.body.token }).expect(
      200,
    );
    assert.equal((await s.get("members", memberId)).role, "editor");
    const extra = await post("team/invite", { email, role: "member" }).expect(
      200,
    );
    await signIn({ email, password: pass, invite: extra.body.token }).expect(
      409,
    );
    // Archived companies can be found and restored.
    const domain = "archive-" + randomUUID() + ".com";
    const old = (
      await post("companies", { ...deal, domain, name: "Old " + domain })
    ).body.id;
    await post("companies/" + old + "/archive", { version: 1 }).expect(200);
    const clash = await post("companies", { ...deal, domain }).expect(409);
    assert.match(clash.body.error, /is archived with this website/);
    const listed = await agent
      .get(urlBase + "companies?archived=1&q=" + domain)
      .expect(200);
    assert.deepEqual(
      listed.body.items.map((c: { id: string }) => c.id),
      [old],
    );
    await post("companies/" + old + "/restore", { version: 2 }).expect(200);
    await post("companies/" + old + "/restore", { version: 3 }).expect(409);
    await post("companies", { ...deal, domain }).expect(409);
    // Record filters return only that record, and never another workspace's.
    const own = (
      await agent.get(urlBase + "activities?companyId=" + id).expect(200)
    ).body;
    assert.ok(own.length);
    assert.ok(own.every((a: { companyId: string }) => a.companyId === id));
    const outside = await scope(other.id).first(
      "SELECT companyId FROM activities WHERE w=? LIMIT 1",
    );
    assert.deepEqual(
      (await agent.get(urlBase + "activities?companyId=" + outside.companyId))
        .body,
      [],
    );
    await agent.get(urlBase + "activities?companyId=x").expect(422);
    const token = randomUUID(),
      eventToken = randomUUID(),
      deliveryToken = randomUUID();
    const keys = [
      { workspace: w, scope: "search", digest: hash(token) },
      { workspace: w, scope: "events", digest: hash(eventToken) },
      { workspace: w, scope: "delivery", digest: hash(deliveryToken) },
    ];
    const machine = (path: string, secret: string, body = {}) =>
      request(app)
        .post(path)
        .set("Authorization", "Bearer " + secret)
        .send(body);
    const integrations = async () =>
      (await agent.get(urlBase + "integrations").expect(200)).body.n8n;
    process.env.N8N_URL = "https://user:secret@example.test/?api_key=unsafe";
    process.env.N8N_INTERNAL_URL = "";
    process.env.N8N_WORKSPACE_PATHS = "false";
    process.env.MACHINE_KEYS = JSON.stringify([
      ...keys,
      { ...keys[0], workspace: other.id },
    ]);
    await machine("/automation/tick", token).expect(503);
    const invalid = await integrations();
    assert.equal(invalid.invalid, true);
    assert.equal(invalid.url, "");
    assert.deepEqual(invalid.scopes, []);
    process.env.N8N_URL = "https://editor.example.test/";
    // Exercise readiness against a local stub, never a configured n8n instance.
    const { createServer } = await import("node:http");
    const stub = createServer((req, res) => {
      res.writeHead(req.url === "/healthz/readiness" ? 200 : 404);
      res.end('{"status":"ok"}');
    });
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
    try {
      const address = stub.address();
      assert.ok(address && typeof address === "object");
      process.env.N8N_INTERNAL_URL = "http://127.0.0.1:" + address.port;
      process.env.MACHINE_KEYS = JSON.stringify(keys);
      const info = await integrations();
      assert.equal(info.healthy, true);
      assert.equal(
        info.webhookUrl,
        "https://editor.example.test/webhook/astra-events",
      );
      assert.deepEqual(info.scopes, ["search", "events", "delivery"]);
      process.env.MACHINE_KEYS = JSON.stringify([
        ...keys,
        { workspace: other.id, scope: "events", digest: hash(randomUUID()) },
      ]);
      assert.equal((await integrations()).webhookUrl, "");
      process.env.N8N_WORKSPACE_PATHS = "true";
      assert.equal(
        (await integrations()).webhookUrl,
        info.webhookUrl + "-" + w,
      );
    } finally {
      stub.close();
      process.env.N8N_URL = "";
      process.env.N8N_INTERNAL_URL = "";
      process.env.MACHINE_KEYS = JSON.stringify(keys);
    }
    await machine("/outreach/tick", token).expect(401);
    await machine("/outreach/event", deliveryToken).expect(401);
    await machine("/outreach/event", eventToken, { kind: "replied" }).expect(
      422,
    );
    await machine("/outreach/tick", deliveryToken).expect(200, {
      claimed: false,
    });
    await post("integrations/n8n/trigger", { scope: "events" }).expect(422);
    await post("integrations/n8n/trigger", { scope: "delivery" }).expect(200, {
      ok: true,
      scope: "delivery",
      result: { claimed: false },
    });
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
      for (const channel of ["email", "linkedin"]) {
        const updated = await s.get("contacts", c.id);
        await post("contacts/" + c.id + "/marketing-consent", {
          channel,
          recipient: updated[channel],
          status: "granted",
          evidenceRef: "fixture-opt-in",
        }).expect(200);
      }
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
      await machine("/outreach/event", eventToken, event).expect(200, {
        accepted: true,
      });
      await machine("/outreach/event", eventToken, event).expect(200, {
        duplicate: true,
      });
      for (const k of [campaign, linked])
        assert.equal((await s.get("campaigns", k)).status, kind);
    }
    // An opted-out address on a second contact must not hold up other sends.
    const shared = randomUUID() + "@example.test";
    const queue = [];
    for (const address of [shared, shared, randomUUID() + "@example.test"]) {
      const contactId = (
        await post("contacts", {
          companyId,
          name: "Queue Person",
          role: "CEO",
          email: address,
        }).expect(200)
      ).body.id;
      await post("contacts/" + contactId + "/marketing-consent", {
        channel: "email",
        recipient: address,
        status: "granted",
        evidenceRef: "fixture-opt-in",
      }).expect(200);
      const [campaign] = (
        await post("campaigns/generate", {
          contactId,
          offer: "A pilot",
          tone: "Warm",
          sender: "Alex",
          cta: "Meet?",
        }).expect(200)
      ).body.ids;
      await post("campaigns/" + campaign + "/approve", { version: 1 }).expect(
        200,
      );
      queue.push({ contactId, campaign });
    }
    await post("contacts/" + queue[0].contactId + "/event", {
      kind: "opted out",
    }).expect(200);
    for (const [i, { campaign }] of queue.slice(1).entries())
      await s.exec(
        "UPDATE campaigns SET status='scheduled',nextAt='2019-01-0" +
          (i + 1) +
          "' WHERE w=? AND id=?",
        [campaign],
      );
    const delivered: string[] = [];
    await dispatch(w, at, async (p) => {
      delivered.push(p.campaignId);
      return { state: "sent", receipt: "test-receipt" };
    });
    assert.deepEqual(delivered, [queue[2].campaign]);
    assert.equal(
      (await s.get("campaigns", queue[1].campaign)).status,
      "stopped",
    );
    // A retry reuses finished sources, and a last failure keeps the rest.
    const letters = () =>
      "Co " + randomUUID().replace(/[^a-z]/g, "") + "x".repeat(3);
    const rule = await s.first("SELECT * FROM rules WHERE w=?");
    const bad = "https://broken-" + randomUUID() + ".example/";
    await s.add("sources", { ruleId: rule.id, url: bad });
    const day = (n: number) => new Date(+at + n * 86400000);
    const search = async (n: number, failures: number, status = 502) => {
      const { runId } = await tick(w, day(n));
      const calls: string[] = [];
      let left = failures;
      for (let i = 0; i < 3; i++)
        await work(w, async (_w, url) => {
          calls.push(url);
          if (url === bad && left-- > 0) throw new Problem(status, "Test stop");
          return [fixture(letters() + letters())];
        });
      const job = await s.first("SELECT * FROM jobs WHERE w=? AND runId=?", [
        runId,
      ]);
      assert.equal(job.results, null);
      return { calls, run: await s.get("runs", runId!) };
    };
    const total = Number(
      (await s.first("SELECT COUNT(*) n FROM sources WHERE w=?")).n,
    );
    const retried = await search(400, 1);
    assert.equal(retried.calls.length, total + 1);
    assert.equal(retried.run.status, "complete");
    assert.equal(retried.run.found, total);
    assert.equal(retried.run.error, null);
    const partial = await search(401, 9);
    assert.equal(partial.calls.length, total + 2);
    assert.equal(partial.run.status, "complete");
    assert.equal(partial.run.found, total - 1);
    assert.match(partial.run.error, /1 of \d+ sources failed. Test stop/);
    const limited = await search(402, 9, 429);
    assert.equal(limited.calls.length, total);
    assert.equal(limited.run.status, "complete");
    await s.exec("DELETE FROM sources WHERE w=? AND url=?", [bad]);
    // Sign-in limits apply per visitor, and successful sign-ins are free.
    const attempt = (ip: string, password: string) =>
      request(app)
        .post(urlBase + "auth/login")
        .set("x-astra", "1")
        .set("X-Forwarded-For", "203.0.113.99, " + ip)
        .send({ email, password });
    for (let i = 0; i < 35; i++) await attempt("198.51.100.1", "x").expect(401);
    await attempt("198.51.100.1", pass).expect(429);
    for (let i = 0; i < 40; i++)
      await attempt("198.51.100.2", pass).expect(200);
    await post("auth/logout", {}).expect(200);
    await agent.get(urlBase + "dashboard").expect(401);
  },
);
