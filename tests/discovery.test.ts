import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import request from "supertest";
import "dotenv/config";

test(
  "Dashboard discovery, n8n confirmation, website enrichment and workspace isolation",
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const url = process.env.TEST_DATABASE_URL!;
    assert.ok(new URL(url).pathname.endsWith("_test"));
    process.env.DATABASE_URL = url;
    process.env.NODE_ENV = "test";
    process.env.N8N_URL = "";
    process.env.ALLOWED_HOSTS = "approved.example";
    const { app } = await import("../apps/api/app");
    const { pool, hash, scope } = await import("../apps/api/db");
    const { register } = await import("../apps/api/auth");
    const { canDiscover } = await import("../apps/api/ai");
    const { work } = await import("../apps/api/leads");
    const { enrichOne } = await import("../apps/api/research");
    t.after(() => pool.end());
    assert.equal(canDiscover(), false);
    const session = async () => {
      const agent = request.agent(app),
        email = randomUUID() + "@example.test",
        password = randomUUID();
      const { w } = await register(email, password, "Studio", "Asia/Kolkata");
      const login = await agent
        .post("/api/v1/auth/login")
        .set("x-astra", "1")
        .send({ email, password })
        .expect(200);
      const post = (p: string, body: object) =>
        agent
          .post("/api/v1/" + p)
          .set("x-astra", "1")
          .set("x-csrf", login.body.csrf)
          .send(body);
      const state = async () =>
        (await agent.get("/api/v1/discovery").expect(200)).body;
      return { agent, post, state, w };
    };
    const a = await session(),
      b = await session(),
      s = scope(a.w);
    const searchKey = randomUUID(),
      header = randomUUID(),
      other = randomUUID();
    process.env.MACHINE_KEYS = JSON.stringify([
      { workspace: a.w, scope: "search", digest: hash(searchKey) },
      { workspace: b.w, scope: "search", digest: hash(other) },
    ]);
    process.env.N8N_DISCOVERY_KEYS = JSON.stringify([
      { workspace: a.w, token: header },
    ]);
    const callback = (key: string, runId: string) =>
      request(app)
        .post("/automation/discover")
        .set("Authorization", "Bearer " + key)
        .send({ runId });
    let mode = "ok";
    const server = createServer(async (req, res) => {
      let raw = "";
      for await (const part of req) raw += part;
      const body = JSON.parse(raw);
      if (
        Object.keys(body).join(",") !== "runId" ||
        req.url !== "/webhook/ci360-discovery-" + a.w ||
        req.headers["x-discovery-key"] !== header
      ) {
        res.writeHead(403).end();
        return;
      }
      if (mode === "ok") await callback(searchKey, body.runId);
      res.writeHead(200).end("{}");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    t.after(() => {
      server.close();
    });
    const address = server.address();
    assert.ok(address && typeof address === "object");
    process.env.N8N_INTERNAL_URL = "http://127.0.0.1:" + address.port;
    const search = {
      brief: "Packaging businesses",
      via: "n8n",
      urls: ["https://approved.example/"],
    };
    assert.equal((await a.state()).n8n, true);
    await b.post("discovery", search).expect(503);
    const job = await a.post("discovery", search).expect(202);
    const key = job.body.runId;
    await callback(other, key).expect(404);
    assert.equal(
      (await callback(searchKey, key).expect(200)).body.duplicate,
      true,
    );
    assert.equal(
      (
        await s.first("SELECT COUNT(*) n FROM jobs WHERE w=? AND runId=?", [
          key,
        ])
      ).n,
      1,
    );
    await a.post("discovery", search).expect(409);
    await work(a.w);
    const done = await a.state();
    assert.equal(done.latest.status, "complete");
    assert.equal(done.leads.length, 2);
    mode = "noCallback";
    await a.post("discovery", search).expect(502);
    await a.post("discovery", { ...search, via: "direct" }).expect(202);
    await work(a.w);
    assert.equal((await a.state()).latest.duplicates, 2);

    const binding = await a
      .post("intake-bindings", { formId: "contact", label: "Website" })
      .expect(200);
    await a.post("discovery/settings", { auto: true }).expect(200);
    const submission = {
      formId: "contact",
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      contact: {
        name: "Mira",
        company: "Westport Demo",
        email: "mira@westportdemo.example",
        website: "https://westportdemo.example/",
      },
      service: "Design",
      purpose: "respond_to_quote",
    };
    const send = () =>
      request(app)
        .post("/intake/forms")
        .set("Authorization", "Bearer " + binding.body.token)
        .send(submission);
    const receipt = await send().expect(201);
    const eid = receipt.body.enquiryId;
    await send().expect(200);
    assert.equal((await a.state()).inbox.length, 1);
    await Promise.all([enrichOne(a.w), enrichOne(a.w)]);
    const stored = await s.get("enquiries", eid);
    assert.equal(stored.researchStatus, "complete");
    assert.equal(stored.permissionStatus, "reply_only");
    assert.ok(stored.researchData.facts.length);
    assert.equal(stored.researchData.contacts, undefined);
    await b.post("enquiries/" + eid + "/research", {}).expect(404);
    await a
      .post("enquiries/" + eid + "/withdraw", { version: stored.version })
      .expect(200);
    assert.equal((await s.get("enquiries", eid)).researchData, null);
    await a.post("enquiries/" + eid + "/research", {}).expect(409);
    await send().expect(200);
    assert.equal((await a.state()).inbox.length, 0);
    assert.equal((await b.state()).leads.length, 0);
    assert.equal((await b.state()).inbox.length, 0);
  },
);
