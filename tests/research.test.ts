import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import "dotenv/config";
import { randomUUID } from "node:crypto";

test(
  "M4 company research, confidence, competing identity, deduplication preserving source & manual edits, low-score inbound visibility, and failure modes",
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const url = process.env.TEST_DATABASE_URL!;
    assert.ok(new URL(url).pathname.endsWith("_test"));
    process.env.DATABASE_URL = url;
    process.env.NODE_ENV = "test";
    process.env.TRUST_PROXY = "1";

    const { app } = await import("../apps/api/app");
    const { pool, scope, tx, Problem } = await import("../apps/api/db");
    const { register } = await import("../apps/api/auth");
    const { ingest, tick, work } = await import("../apps/api/leads");
    const { fixture, parseReply, validateLeads } = await import("../apps/api/ai");
    t.after(() => pool.end());

    const emailA = "m4-a-" + randomUUID() + "@example.test";
    const passA = randomUUID();
    const regA = await register(emailA, passA, "M4 Research Agency", "UTC");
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

    // Configure an enabled search rule with 2 approved sources
    await reqA("post", "search-rules", {
      brief: "Find logistics companies expanding in India",
      zone: "UTC",
      startAt: "00:00",
      enabled: true,
      autoAdd: true,
      threshold: 80,
      sources: [
        "https://dir-one.example/listings",
        "https://dir-two.example/listings",
      ],
    }).expect(200);
    const rule = await sA.first("SELECT * FROM rules WHERE w=?");

    // 1. Ingest research lead with source, timestamp, evidence, and field confidence
    const run1 = await sA.add("runs", {
      ruleId: rule.id,
      localDay: "2026-12-11",
    });
    const lead1 = fixture("Vanguard Freight", 90);
    const observed1 = new Date("2026-12-11T09:00:00Z");
    const candId = await tx((db) =>
      ingest(
        scope(wA, db),
        run1,
        { autoAdd: false, threshold: 80 },
        lead1,
        "https://dir-one.example/listings",
        observed1,
      ),
    );
    assert.ok(candId);

    const candRow = await sA.get("candidates", candId!);
    assert.equal(candRow.sourceUrl, "https://dir-one.example/listings");
    assert.equal(new Date(candRow.observedAt).toISOString(), observed1.toISOString());
    assert.equal(candRow.identityConflict, 0);

    const facts1 = await sA.list(
      "SELECT * FROM facts WHERE w=? AND candidateId=?",
      [candId],
    );
    assert.ok(facts1.length > 0);
    assert.ok(facts1.every((f) => Number(f.confidence) >= 0 && Number(f.confidence) <= 100));

    // Promote candidate to company
    const promoted = await reqA("post", `leads/${candId}/promote`, {
      version: 1,
    }).expect(200);
    const companyId = promoted.body.id as string;

    // 2. Manual correction on a fact (marks manualOverride = 1)
    const sectorFact = await sA.first(
      "SELECT * FROM facts WHERE w=? AND companyId=? AND field='sector'",
      [companyId],
    );
    assert.ok(sectorFact);
    await reqA("patch", `facts/${sectorFact.id}`, {
      detail: "Cold-chain & express logistics (verified by call)",
      confidence: 100,
      version: sectorFact.version,
    }).expect(200);

    // 3. Lead deduplication: same domain from a SECOND source must NOT lose the source
    //    AND must NOT overwrite the manual correction!
    const run2 = await sA.add("runs", {
      ruleId: rule.id,
      localDay: "2026-12-12",
    });
    const observed2 = new Date("2026-12-12T10:30:00Z");
    const dupLead = fixture("Vanguard Freight", 95);
    const dupId = await tx((db) =>
      ingest(
        scope(wA, db),
        run2,
        { autoAdd: true, threshold: 80 },
        dupLead,
        "https://dir-two.example/listings",
        observed2,
      ),
    );
    assert.equal(dupId, undefined);
    // Source preserved in candidate_sources
    const sources = await sA.list(
      "SELECT * FROM candidate_sources WHERE w=? AND companyId=? ORDER BY observedAt ASC",
      [companyId],
    );
    assert.equal(sources.length, 2);
    assert.deepEqual(
      sources.map((s) => s.url),
      [
        "https://dir-one.example/listings",
        "https://dir-two.example/listings",
      ],
    );
    // Manual correction preserved!
    const sectorAfter = await sA.get("facts", sectorFact.id);
    assert.equal(
      sectorAfter.detail,
      "Cold-chain & express logistics (verified by call)",
    );
    assert.equal(sectorAfter.manualOverride, 1);

    // 4. Competing identity match (same normalized company name, DIFFERENT domain) ->
    //    flagged for review, NOT auto-added even though score >= threshold & autoAdd=true!
    const competing = {
      ...fixture("Vanguard Freight", 96),
      domain: "vanguard-freight-other.example",
    };
    const compCandId = await tx((db) =>
      ingest(
        scope(wA, db),
        run2,
        { autoAdd: true, threshold: 80 },
        competing,
        "https://dir-two.example/listings",
        observed2,
      ),
    );
    assert.ok(compCandId);
    const compRow = await sA.get("candidates", compCandId!);
    assert.equal(compRow.status, "review");
    assert.equal(compRow.identityConflict, 1);
    assert.equal(compRow.competingCompanyId, companyId);
    assert.equal(compRow.reviewRequired, 1);

    // 5. Genuine inbound request stays visible regardless of low qualification score (e.g. score=10)
    const bind = await reqA("post", "intake-bindings", {
      formId: "m4-inbound",
      label: "M4 Inbound Form",
    }).expect(200);
    const enqRes = await request(app)
      .post("/intake/forms")
      .set("Authorization", "Bearer " + bind.body.token)
      .send({
        eventId: "m4-low-score-" + randomUUID(),
        formId: "m4-inbound",
        occurredAt: "2026-12-12T11:00:00Z",
        contact: { email: "small-biz-" + randomUUID() + "@example.test" },
        service: "website",
        purpose: "respond_to_quote",
        marketingOptIn: false,
      })
      .expect(201);
    await reqA("post", `enquiries/${enqRes.body.enquiryId}/qualify`, {
      score: 10,
      summary: "Small budget signal, but genuine inbound quote request",
    }).expect(200);
    const enqList = await agentA.get("/api/v1/enquiries").expect(200);
    const foundEnq = enqList.body.items.find(
      (e: { id: string }) => e.id === enqRes.body.enquiryId,
    );
    assert.ok(foundEnq);
    assert.equal(foundEnq.status, "open");
    assert.equal(foundEnq.qualificationScore, 10);

    // 6. Test missing evidence, malformed AI output, and quota exhaustion (429)
    assert.throws(
      () => validateLeads([fixture("NoMatch Corp", 90)], "Unrelated page text"),
      /No lead had valid evidence/,
    );
    assert.throws(
      () =>
        parseReply({
          stop_reason: "end_turn",
          content: [{ type: "text", text: "{malformed json" }],
        }),
      /not valid JSON/,
    );
    const quotaTick = await tick(wA, new Date("2026-12-20T12:00:00Z"));
    assert.equal(quotaTick.queued, true);
    await work(wA, async () => {
      throw new Problem(429, "Daily AI limit reached");
    });
    const quotaRun = await sA.get("runs", quotaTick.runId!);
    assert.equal(quotaRun.status, "failed");
    assert.match(String(quotaRun.error), /Daily AI limit reached/);
  },
);
