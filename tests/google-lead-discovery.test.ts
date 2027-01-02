import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import request from "supertest";
import "dotenv/config";
import type { IndexedTransport } from "../apps/api/google-leads";

test("D1 unit checks: Google Cloud search request builder, scoring, and source-sync template", async () => {
  const { buildGoogleCloudSearchRequest, canDiscover } =
    await import("../apps/api/ai");
  const { scoreCandidateEvidence } = await import("../packages/shared/index");

  assert.equal(canDiscover(), false);

  const reqObj = buildGoogleCloudSearchRequest({
    query: "packaging manufacturers",
    city: "Ahmedabad",
    country: "IN",
    pageSize: 10,
  });
  assert.equal(reqObj.query, "packaging manufacturers");
  assert.equal(reqObj.filter, 'city: ANY("Ahmedabad") AND country: ANY("IN")');
  assert.equal(reqObj.pageSize, 10);

  // Riverpack score = 80 (high_fit), Lotus Boxes = 70 (needs_review)
  const riverpack = scoreCandidateEvidence({
    sectorMatches: true,
    locationMatches: true,
    identityAgreed: true,
    hasPublishedContact: true,
    hasExplicitIntent: false,
  });
  assert.equal(riverpack.total, 80);
  assert.equal(riverpack.band, "high_fit");

  const lotus = scoreCandidateEvidence({
    sectorMatches: true,
    locationMatches: true,
    identityAgreed: true,
    hasPublishedContact: false,
    hasExplicitIntent: false,
  });
  assert.equal(lotus.total, 70);
  assert.equal(lotus.band, "needs_review");

  const syncWf = JSON.parse(readFileSync("n8n/source-sync.json", "utf8"));
  assert.equal(syncWf.active, false);
  const postNode = syncWf.nodes.find((n: { id: string }) => n.id === "post");
  assert.equal(
    postNode.parameters.url,
    "http://api:4180/automation/source-batches",
  );
  assert.equal(postNode.credentials.httpHeaderAuth.id, "CONFIGURE_sources");
});

test(
  "D1 Google Cloud index 6-row paginated search via n8n, 51-row source sync, zero-result brief, and Google Ads webhook",
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const url = process.env.TEST_DATABASE_URL!;
    assert.ok(new URL(url).pathname.endsWith("_test"));
    process.env.DATABASE_URL = url;
    process.env.NODE_ENV = "test";
    process.env.DEMO = "true";

    const { app } = await import("../apps/api/app");
    const { pool, hash, scope } = await import("../apps/api/db");
    const { register } = await import("../apps/api/auth");
    const { work } = await import("../apps/api/leads");
    const { DEMO_FIXTURE_PAGES, extractFromFixturePage } =
      await import("../apps/api/google-leads");
    const { validateLeads } = await import("../apps/api/ai");
    t.after(() => pool.end());

    const makeSession = async (name: string) => {
      const agent = request.agent(app);
      const email = `d1-${name}-${randomUUID()}@example.test`;
      const password = randomUUID();
      const { w } = await register(email, password, name, "Asia/Kolkata");
      const login = await agent
        .post("/api/v1/auth/login")
        .set("x-astra", "1")
        .send({ email, password })
        .expect(200);
      const post = (
        p: string,
        body: object,
        extraHeaders: Record<string, string> = {},
      ) => {
        let req = agent
          .post("/api/v1/" + p)
          .set("x-astra", "1")
          .set("x-csrf", login.body.csrf);
        for (const [k, v] of Object.entries(extraHeaders)) req = req.set(k, v);
        return req.send(body);
      };
      return { agent, post, w };
    };

    const a = await makeSession("ahmedabad-agency");
    const b = await makeSession("other-agency");
    const sA = scope(a.w);
    const { providerFixtures } = await import("./provider-fixtures");
    const { cloudSearch } = await import("../apps/api/google-search");
    const { extractIndexed } = await import("../apps/api/ai");
    const c = await makeSession("provider-contract");
    const f = await providerFixtures(c.w);
    const start = await c
      .post("discovery", {
        brief: "Packaging manufacturers in Ahmedabad",
        via: "direct",
        source: { kind: "google_cloud_index", connectionId: f.connection.id },
      })
      .expect(202);
    await work(c.w, undefined, f.transport);
    const result = await c.agent
      .get("/api/v1/discovery/runs/" + start.body.runId)
      .expect(200);
    assert.equal(result.body.counts.new, 2);
    assert.deepEqual(f.calls, { search: 2, page: 2, claude: 2 });
    const mockSearch = (w: string, status: number) =>
      cloudSearch(
        scope(w),
        f.connection.id,
        async () => "test",
        async () =>
          Response.json(
            {
              results: [
                {
                  document: {
                    id: f.records[0].id,
                    structData: { revision: 999 },
                  },
                },
              ],
            },
            { status },
          ),
      )({ query: "packaging", pageSize: 10 }, 0);
    assert.equal((await mockSearch(c.w, 200)).rows[0].licenseStatus, "stale");
    await assert.rejects(mockSearch(c.w, 429), /quota/);
    await assert.rejects(mockSearch(c.w, 403), /denied/);
    await assert.rejects(mockSearch(a.w, 200), /dedicated/);
    const site = "https://riverpack.example/";
    const fabricated = extractFromFixturePage(site, DEMO_FIXTURE_PAGES[site]);
    fabricated[0].facts[2].detail = "info@riverpack.example";
    await assert.rejects(
      extractIndexed(
        c.w,
        site,
        DEMO_FIXTURE_PAGES[site],
        "Packaging",
        async () => fabricated,
      ),
    );

    const searchKey = randomUUID();
    const sourcesKey = randomUUID();
    const discoveryHeader = randomUUID();
    process.env.MACHINE_KEYS = JSON.stringify([
      { workspace: a.w, scope: "search", digest: hash(searchKey) },
      { workspace: a.w, scope: "sources", digest: hash(sourcesKey) },
    ]);
    process.env.N8N_DISCOVERY_KEYS = JSON.stringify([
      { workspace: a.w, token: discoveryHeader },
    ]);

    // Local n8n discovery webhook stub that executes the exact callback contract
    const callback = (runId: string) =>
      request(app)
        .post("/automation/discover")
        .set("Authorization", "Bearer " + searchKey)
        .send({ runId });
    const n8nStub = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      if (
        req.url !== "/webhook/ci360-discovery-" + a.w ||
        req.headers["x-discovery-key"] !== discoveryHeader ||
        Object.keys(body).join(",") !== "runId"
      ) {
        res.writeHead(403).end();
        return;
      }
      await callback(body.runId);
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end('{"queued":true}');
    });
    await new Promise<void>((r) => n8nStub.listen(0, "127.0.0.1", r));
    t.after(() => n8nStub.close());
    const addr = n8nStub.address();
    assert.ok(addr && typeof addr === "object");
    process.env.N8N_URL = `http://127.0.0.1:${addr.port}`;
    process.env.N8N_INTERNAL_URL = `http://127.0.0.1:${addr.port}`;

    // 1. Legacy google:true MUST fail with 422 migration error
    await a
      .post("discovery", {
        brief: "Packaging manufacturers in Ahmedabad",
        via: "direct",
        google: true,
      })
      .expect(422);

    // 2. Create approved data source & sync 51 rows across 2 batches (50 + 1)
    const dsRes = await a
      .post("data-sources", {
        name: "Gujarat Licensed Industrial Directory",
        supplier: "Gujarat Trade Federation",
        sourceKind: "google_cloud_index",
        licenseRef: "LIC-GUJ-2027-01",
        allowedHosts: [
          "riverpack.example",
          "lotusboxes.example",
          "offline.example",
          "badai.example",
        ],
        coverage: {
          cities: ["Ahmedabad"],
          industries: ["packaging manufacturing"],
        },
      })
      .expect(201);
    const connId = dsRes.body.id;

    process.env.MACHINE_KEYS = JSON.stringify([
      { workspace: a.w, scope: "search", digest: hash(searchKey) },
      {
        workspace: a.w,
        scope: "sources",
        digest: hash(sourcesKey),
        connectionId: connId,
      },
    ]);
    await request(app)
      .post("/automation/source-batches")
      .set("Authorization", "Bearer " + sourcesKey)
      .send({ connectionId: randomUUID() })
      .expect(403);
    const makeRows = (start: number, count: number) =>
      Array.from({ length: count }, (_, i) => ({
        external_id: `ext-${start + i}`,
        company: `Packaging Unit ${start + i}`,
        industry: "packaging manufacturing",
        city: "Ahmedabad",
        country: "IN",
        website: `https://unit${start + i}.example/`,
        updated_at: "2026-12-01T09:00:00Z",
      }));

    const batch1 = await request(app)
      .post("/automation/source-batches")
      .set("Authorization", "Bearer " + sourcesKey)
      .send({
        connectionId: connId,
        sessionId: "sess-1",
        batchId: "sess-1-b1",
        cursor: "cursor-50",
        rows: makeRows(1, 50),
      })
      .expect(201);
    assert.equal(batch1.body.inserted, 50);

    const batch2Payload = {
      connectionId: connId,
      sessionId: "sess-1",
      batchId: "sess-1-b2",
      cursor: "cursor-51",
      rows: makeRows(51, 1),
    };
    const batch2 = await request(app)
      .post("/automation/source-batches")
      .set("Authorization", "Bearer " + sourcesKey)
      .send(batch2Payload)
      .expect(201);
    assert.equal(batch2.body.inserted, 1);
    assert.equal(batch2.body.totalActiveRecords, 51);

    // Exact replay returns 200 duplicate:true; conflicting payload returns 409
    const dupBatch = await request(app)
      .post("/automation/source-batches")
      .set("Authorization", "Bearer " + sourcesKey)
      .send(batch2Payload)
      .expect(200);
    assert.equal(dupBatch.body.duplicate, true);

    await request(app)
      .post("/automation/source-batches")
      .set("Authorization", "Bearer " + sourcesKey)
      .send({
        ...batch2Payload,
        rows: [{ ...batch2Payload.rows[0], company: "Tampered Name" }],
      })
      .expect(409);

    // Second sync: 1 updated + 1 new
    const sync2 = await request(app)
      .post("/automation/source-batches")
      .set("Authorization", "Bearer " + sourcesKey)
      .send({
        connectionId: connId,
        sessionId: "sess-2",
        batchId: "sess-2-b1",
        rows: [
          { ...makeRows(1, 1)[0], company: "Packaging Unit 1 Renamed" },
          ...makeRows(52, 1),
        ],
      })
      .expect(201);
    assert.equal(sync2.body.inserted, 1);
    assert.equal(sync2.body.updated, 1);

    // 3. Six-row paginated search (2 pages of 3) through n8n + Idempotency-Key
    const idemKey = "d1-six-row-" + randomUUID();
    const searchPayload = {
      brief:
        "Packaging manufacturers in Ahmedabad looking for website redesign and lead generation",
      via: "n8n",
      source: { kind: "google_cloud_index", connectionId: connId },
      filters: {
        industry: "packaging manufacturing",
        city: "Ahmedabad",
        country: "IN",
        services: ["website redesign", "lead generation"],
        requireExplicitIntent: false,
      },
      maxRecords: 10,
      maxPagesPerCompany: 2,
    };

    const startRes = await a
      .post("discovery", searchPayload, { "Idempotency-Key": idemKey })
      .expect(202);
    const runId = startRes.body.runId;

    // Double-click replay with same Idempotency-Key returns same runId
    const replayRes = await a
      .post("discovery", searchPayload, { "Idempotency-Key": idemKey })
      .expect(202);
    assert.equal(replayRes.body.runId, runId);
    assert.equal(replayRes.body.duplicate, true);

    // Same Idempotency-Key with changed filters returns 409
    await a
      .post(
        "discovery",
        {
          ...searchPayload,
          filters: { ...searchPayload.filters, city: "Surat" },
        },
        { "Idempotency-Key": idemKey },
      )
      .expect(409);

    // Replaying n8n callback returns duplicate:true without adding a job
    const cbDup = await callback(runId).expect(200);
    assert.equal(cbDup.body.duplicate, true);

    // Six-row fixture transport (2 pages of 3)
    const fetchedUrls: string[] = [];
    let extractionCalls = 0;
    const sixRowTransport: IndexedTransport = {
      async searchPage(_req, pageIdx) {
        if (pageIdx === 0) {
          return {
            nextPageToken: "page-2",
            rows: [
              {
                externalId: "row-A",
                revision: 1,
                company: "Riverpack Cartons",
                industry: "packaging manufacturing",
                city: "Ahmedabad",
                country: "IN",
                website: "https://riverpack.example/",
                licenseStatus: "active",
              },
              {
                externalId: "row-B",
                revision: 1,
                company: "Riverpack Cartons",
                industry: "packaging manufacturing",
                city: "Ahmedabad",
                country: "IN",
                website: "https://riverpack.example/",
                licenseStatus: "active",
              },
              {
                externalId: "row-C",
                revision: 1,
                company: "Lotus Boxes",
                industry: "packaging manufacturing",
                city: "Ahmedabad",
                country: "IN",
                website: "https://lotusboxes.example/",
                licenseStatus: "active",
              },
            ],
          };
        }
        return {
          rows: [
            {
              externalId: "row-D",
              revision: 1,
              company: "Revoked Pack Co",
              industry: "packaging manufacturing",
              city: "Ahmedabad",
              country: "IN",
              website: "https://revoked.example/",
              licenseStatus: "revoked",
            },
            {
              externalId: "row-E",
              revision: 1,
              company: "Offline Pack Co",
              industry: "packaging manufacturing",
              city: "Ahmedabad",
              country: "IN",
              website: "https://offline.example/",
              licenseStatus: "active",
            },
            {
              externalId: "row-F",
              revision: 1,
              company: "Bad AI Pack Co",
              industry: "packaging manufacturing",
              city: "Ahmedabad",
              country: "IN",
              website: "https://badai.example/",
              licenseStatus: "active",
            },
          ],
        };
      },
      async fetchPage(u) {
        fetchedUrls.push(u);
        if (DEMO_FIXTURE_PAGES[u]) return DEMO_FIXTURE_PAGES[u];
        if (u.includes("offline.example")) {
          throw new Error("Approved page unavailable after bounded retries");
        }
        return "Bad AI Pack Co | badai.example\nMinimal page text with no email.";
      },
      async extractLead(_w, u, text) {
        extractionCalls++;
        if (DEMO_FIXTURE_PAGES[u]) return extractFromFixturePage(u, text);
        // Row F: fabricated email -> validateLeads rejects and quarantines
        return validateLeads(
          [
            {
              name: "Bad AI Pack Co",
              domain: "badai.example",
              score: 0,
              reason: "Fabricated contact",
              facts: [
                {
                  field: "email",
                  detail: "fake@badai.example",
                  excerpt: "Contact fake@badai.example",
                  confidence: 99,
                },
              ],
              contacts: [],
            },
          ],
          text,
        );
      },
    };

    // A provider response alone must never authorize fetching a website.
    const licensed = [];
    for (const idx of [0, 1]) {
      const page = await sixRowTransport.searchPage(
        { query: "packaging", pageSize: 10 },
        idx,
      );
      for (const row of page.rows)
        licensed.push({
          external_id: row.externalId,
          company: row.company,
          industry: row.industry,
          city: row.city,
          country: row.country,
          website: row.website,
          updated_at: "2026-12-01T09:00:00Z",
        });
    }
    await request(app)
      .post("/automation/source-batches")
      .set("Authorization", "Bearer " + sourcesKey)
      .send({
        connectionId: connId,
        batchId: "licensed-1",
        sessionId: "licensed",
        rows: licensed,
      })
      .expect(201);
    await work(a.w, undefined, sixRowTransport);
    await callback(runId).expect(200);

    // Verify Row D (revoked) was NEVER fetched, and Row B (duplicate) was NEVER extracted twice
    assert.ok(!fetchedUrls.some((u) => u.includes("revoked.example")));
    assert.equal(extractionCalls, 3); // Row A, Row C, Row F only

    // Verify run detail & exact D1.8 counts
    const detail = await a.agent
      .get(`/api/v1/discovery/runs/${runId}`)
      .expect(200);
    assert.equal(detail.body.run.status, "partial");
    assert.deepEqual(detail.body.counts, {
      matched: 6,
      new: 2,
      duplicate: 1,
      blocked: 1,
      fetch_failed: 1,
      quarantined: 1,
      excluded_intent: 0,
    });
    const rowA = detail.body.rows.find(
      (r: { externalId: string }) => r.externalId === "row-A",
    );
    const rowC = detail.body.rows.find(
      (r: { externalId: string }) => r.externalId === "row-C",
    );
    assert.equal(rowA.score, 80);
    assert.equal(rowC.score, 70);

    // Exactly 2 candidates in Review
    const cands = await sA.list(
      "SELECT id,name,score,status FROM candidates WHERE w=? AND status='review'",
      [],
    );
    assert.equal(cands.length, 2);

    // Workspace B cannot view Workspace A's run
    await b.agent.get(`/api/v1/discovery/runs/${runId}`).expect(404);

    // 4. Unrelated industry & city -> zero matches, zero extraction calls
    const zeroRun = await a
      .post("discovery", {
        brief: "Aerospace turbines in Reykjavik",
        via: "direct",
        source: { kind: "google_cloud_index", connectionId: connId },
        filters: {
          industry: "aerospace",
          city: "Reykjavik",
          country: "IS",
          services: [],
          requireExplicitIntent: false,
        },
      })
      .expect(202);
    await work(a.w);
    const zeroDetail = await a.agent
      .get(`/api/v1/discovery/runs/${zeroRun.body.runId}`)
      .expect(200);
    assert.equal(zeroDetail.body.run.status, "complete");
    assert.equal(zeroDetail.body.counts.matched, 0);

    // 5. Native Google Ads webhook simulation (D1.7)
    const bindRes = await a
      .post("google-ads/bindings", {
        label: "Ahmedabad Website Redesign Ads Form",
        formId: "123456",
        service: "website",
        purpose: "respond_to_quote",
        isTestOnly: true,
      })
      .expect(201);
    const bindingId = bindRes.body.id;
    const googleKey = bindRes.body.googleKey;

    const adsPayload = {
      api_version: "1.0",
      lead_id: "fixture-lead-001",
      google_key: googleKey,
      form_id: 123456,
      campaign_id: 98765,
      is_test: true,
      user_column_data: [
        { column_id: "COMPANY_NAME", string_value: "Riverpack Cartons" },
        { column_id: "EMAIL", string_value: "sales@riverpack.example" },
      ],
    };

    // Wrong key rejected
    await request(app)
      .post(`/webhooks/google-ads/${bindingId}`)
      .send({ ...adsPayload, google_key: "wrong-key" })
      .expect(401);

    // Send exact synthetic test payload TWICE -> 200 {}, 1 test receipt, 0 real enquiries
    await request(app)
      .post(`/webhooks/google-ads/${bindingId}`)
      .send(adsPayload)
      .expect(200, {});
    await request(app)
      .post(`/webhooks/google-ads/${bindingId}`)
      .send(adsPayload)
      .expect(200, {});

    const bindingsCheck = await a.agent
      .get("/api/v1/google-ads/bindings")
      .expect(200);
    assert.equal(bindingsCheck.body.testReceipts.length, 1);
    assert.equal(bindingsCheck.body.testReceipts[0].leadId, "fixture-lead-001");

    const realEnquiries = await sA.list(
      "SELECT id FROM enquiries WHERE w=? AND connector='google_ads'",
      [],
    );
    assert.equal(realEnquiries.length, 0);

    // Live submission (is_test: false) blocked in demo mode
    await request(app)
      .post(`/webhooks/google-ads/${bindingId}`)
      .send({ ...adsPayload, lead_id: "live-blocked-001", is_test: false })
      .expect(403);
  },
);
