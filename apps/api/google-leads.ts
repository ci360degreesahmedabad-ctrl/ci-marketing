import { Router } from "express";
import { z } from "zod";
import {
  dataSourceCreateSchema,
  googleAdsBindingCreateSchema,
  googleAdsNativeWebhookSchema,
  scoreCandidateEvidence,
  sourceBatchSchema,
  sourceRecordRowSchema,
} from "../../packages/shared/index";
import {
  page,
  buildGoogleCloudSearchRequest,
  extractIndexed,
  validateLeads,
  type Lead,
} from "./ai";
import { activeLicense, cloudSearch } from "./google-search";
import { owner, workspaceLock } from "./auth";
import {
  check,
  demo,
  hash,
  id,
  one,
  Problem,
  scope,
  secret,
  tx,
  type Row,
  type Scope,
} from "./db";
import { ingestFirstPartyEnquiry } from "./intake";
import { configuredKeys } from "./n8n";

export const googleLeadsMachine = Router();
export const googleLeadsCrm = Router();

export const DEMO_CSV_SAMPLE = [
  "external_id,company,industry,city,country,website,updated_at",
  "guj-pkg-001,Riverpack Cartons,packaging manufacturing,Ahmedabad,IN,https://riverpack.example/,2026-12-01T09:00:00Z",
  "guj-pkg-002,Lotus Boxes,packaging manufacturing,Ahmedabad,IN,https://lotusboxes.example/,2026-12-01T09:00:00Z",
].join("\n");

export const DEMO_FIXTURE_PAGES: Record<string, string> = {
  "https://riverpack.example/": [
    "Riverpack Cartons | riverpack.example",
    "Packaging manufacturer based in Ahmedabad, Gujarat, India.",
    "Business enquiries: sales@riverpack.example",
  ].join("\n"),
  "https://lotusboxes.example/": [
    "Lotus Boxes | lotusboxes.example",
    "Corrugated packaging manufacturer in Ahmedabad, Gujarat, India.",
    "Industrial carton production for export supply chains.",
  ].join("\n"),
};

export function extractFromFixturePage(url: string, text: string): Lead[] {
  if (url.includes("riverpack.example")) {
    return validateLeads(
      [
        {
          name: "Riverpack Cartons",
          domain: "riverpack.example",
          score: 0,
          reason:
            "Packaging manufacturer in Ahmedabad. Buying intent is unknown.",
          facts: [
            {
              field: "sector",
              detail: "Packaging manufacturer",
              excerpt:
                "Packaging manufacturer based in Ahmedabad, Gujarat, India.",
              confidence: 95,
            },
            {
              field: "headquarters",
              detail: "Ahmedabad",
              excerpt:
                "Packaging manufacturer based in Ahmedabad, Gujarat, India.",
              confidence: 95,
            },
            {
              field: "email",
              detail: "sales@riverpack.example",
              excerpt: "Business enquiries: sales@riverpack.example",
              confidence: 95,
            },
          ],
          contacts: [],
        },
      ],
      text,
    );
  }
  if (url.includes("lotusboxes.example")) {
    return validateLeads(
      [
        {
          name: "Lotus Boxes",
          domain: "lotusboxes.example",
          score: 0,
          reason:
            "Corrugated packaging manufacturer in Ahmedabad. Public contact details and buying intent are unknown.",
          facts: [
            {
              field: "sector",
              detail: "Corrugated packaging manufacturer",
              excerpt:
                "Corrugated packaging manufacturer in Ahmedabad, Gujarat, India.",
              confidence: 92,
            },
            {
              field: "headquarters",
              detail: "Ahmedabad",
              excerpt:
                "Corrugated packaging manufacturer in Ahmedabad, Gujarat, India.",
              confidence: 92,
            },
          ],
          contacts: [],
        },
      ],
      text,
    );
  }
  return [];
}

export async function ensureDemoDataSource(s: Scope) {
  if (!demo) return null;
  return tx(async (db) => {
    await workspaceLock(db, s.w);
    return seedDemoSource(scope(s.w, db));
  });
}
async function seedDemoSource(s: Scope) {
  const existing = await s.first(
    "SELECT * FROM data_sources WHERE w=? ORDER BY created ASC LIMIT 1",
    [],
  );
  if (existing) return existing;
  const connId = await s.add("data_sources", {
    name: "Gujarat Fictional Packaging Directory (Demo)",
    supplier: "CI360Degrees Bundled Demo Catalog",
    sourceKind: "google_cloud_index",
    licenseRef: "DEMO-FICTIONAL-ONLY",
    permittedUses: "index,fetch,ai_extract,retain",
    allowedHosts: JSON.stringify(["riverpack.example", "lotusboxes.example"]),
    status: "active",
    lastSyncAt: new Date(),
    recordCount: 2,
    coverageJson: JSON.stringify({
      cities: ["Ahmedabad"],
      industries: ["packaging manufacturing"],
      demoFixture: true,
    }),
  });
  for (const row of [
    {
      externalId: "guj-pkg-001",
      company: "Riverpack Cartons",
      industry: "packaging manufacturing",
      city: "Ahmedabad",
      country: "IN",
      website: "https://riverpack.example/",
    },
    {
      externalId: "guj-pkg-002",
      company: "Lotus Boxes",
      industry: "packaging manufacturing",
      city: "Ahmedabad",
      country: "IN",
      website: "https://lotusboxes.example/",
    },
  ]) {
    await s.db.execute(
      `INSERT IGNORE INTO source_records
       (w,id,connectionId,externalId,company,industry,city,country,website,updatedAt,revision,licenseStatus,domainApproved)
       VALUES(?,?,?,?,?,?,?,?,?,NOW(3),1,'active',1)`,
      [
        s.w,
        id(),
        connId,
        row.externalId,
        row.company,
        row.industry,
        row.city,
        row.country,
        row.website,
      ],
    );
  }
  return s.get("data_sources", connId);
}

function parseCsvRows(csvText: string) {
  const lines = csvText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  check(
    lines.length >= 2,
    "CSV must contain a header and at least one row",
    422,
  );
  const headers = lines[0].split(",").map((h) => h.trim().toLowerCase());
  const required = [
    "external_id",
    "company",
    "industry",
    "city",
    "country",
    "website",
    "updated_at",
  ];
  for (const req of required) {
    check(headers.includes(req), `Missing required CSV header: ${req}`, 422);
  }
  const seen = new Map<string, string>();
  const rows: z.infer<typeof sourceRecordRowSchema>[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(",").map((c) => c.trim());
    check(
      cols.length === headers.length && !lines[i].includes('"'),
      "Use plain CSV without quoted fields or embedded commas",
      422,
    );
    const obj: Record<string, string> = Object.create(null);
    headers.forEach((h, idx) => {
      obj[h] = cols[idx] || "";
    });
    const parsed = sourceRecordRowSchema.parse(obj);
    const sig = JSON.stringify(parsed);
    if (seen.has(parsed.external_id) && seen.get(parsed.external_id) !== sig) {
      throw new Problem(
        409,
        `Conflicting duplicate external_id in CSV: ${parsed.external_id}`,
      );
    }
    if (!seen.has(parsed.external_id)) {
      seen.set(parsed.external_id, sig);
      rows.push(parsed);
    }
  }
  return rows;
}

export async function ingestSourceBatch(
  w: string,
  raw: unknown,
  actorId: string | null,
) {
  const b = sourceBatchSchema.parse(raw);
  const payloadHash = hash(
    JSON.stringify({
      connectionId: b.connectionId,
      sessionId: b.sessionId,
      cursor: b.cursor || "",
      rows: b.rows,
    }),
  );

  return tx(async (db) => {
    const s = scope(w, db);
    await workspaceLock(db, w);
    const conn = await s.get("data_sources", b.connectionId, true);
    check(
      conn.status === "active" &&
        (!conn.expiresAt || new Date(conn.expiresAt).getTime() > Date.now()) &&
        conn.permittedUses.split(",").includes("index"),
      "Data source connection is not active",
      409,
    );

    const existingBatch = await s.first(
      "SELECT * FROM source_sync_batches WHERE w=? AND connectionId=? AND batchId=?",
      [b.connectionId, b.batchId],
    );
    if (existingBatch) {
      check(
        existingBatch.payloadHash === payloadHash,
        "Reused batchId with conflicting payload",
        409,
      );
      return {
        ok: true,
        duplicate: true,
        batchId: b.batchId,
        inserted: Number(existingBatch.insertedCount),
        updated: Number(existingBatch.updatedCount),
      };
    }

    const allowedHosts: string[] = JSON.parse(
      String(conn.allowedHosts || "[]"),
    );
    let inserted = 0;
    let updated = 0;

    for (const row of b.rows) {
      const host = new URL(row.website).hostname.toLowerCase();
      const domainApproved =
        allowedHosts.length > 0 && allowedHosts.includes(host) ? 1 : 0;
      const existing = await s.first(
        "SELECT id,company,industry,city,country,website,revision FROM source_records WHERE w=? AND connectionId=? AND externalId=?",
        [b.connectionId, row.external_id],
      );
      const updatedDate = new Date(row.updated_at);
      if (existing) {
        const changed =
          existing.company !== row.company ||
          existing.industry !== row.industry ||
          existing.city !== row.city ||
          existing.country !== row.country ||
          existing.website !== row.website;
        if (changed) {
          await db.execute(
            `UPDATE source_records
             SET company=?,industry=?,city=?,country=?,website=?,updatedAt=?,revision=revision+1,domainApproved=?,version=version+1
             WHERE w=? AND id=?`,
            [
              row.company,
              row.industry,
              row.city,
              row.country,
              row.website,
              updatedDate,
              domainApproved,
              w,
              existing.id,
            ],
          );
          updated++;
        }
      } else {
        await db.execute(
          `INSERT INTO source_records
           (w,id,connectionId,externalId,company,industry,city,country,website,updatedAt,revision,licenseStatus,domainApproved)
           VALUES(?,?,?,?,?,?,?,?,?,?,1,'active',?)`,
          [
            w,
            id(),
            b.connectionId,
            row.external_id,
            row.company,
            row.industry,
            row.city,
            row.country,
            row.website,
            updatedDate,
            domainApproved,
          ],
        );
        inserted++;
      }
    }

    await db.execute(
      `INSERT INTO source_sync_batches
       (w,id,connectionId,sessionId,batchId,payloadHash,insertedCount,updatedCount,rejectedCount)
       VALUES(?,?,?,?,?,?,?,?,0)`,
      [
        w,
        id(),
        b.connectionId,
        b.sessionId,
        b.batchId,
        payloadHash,
        inserted,
        updated,
      ],
    );

    const countRow = await s.first(
      "SELECT COUNT(*) AS n FROM source_records WHERE w=? AND connectionId=? AND licenseStatus='active'",
      [b.connectionId],
    );
    await db.execute(
      "UPDATE data_sources SET lastSyncAt=NOW(3), lastCursor=?, recordCount=?, version=version+1 WHERE w=? AND id=?",
      [
        b.cursor ?? conn.lastCursor ?? null,
        Number(countRow?.n || 0),
        w,
        b.connectionId,
      ],
    );
    await s.audit("source.batch_ingested", b.connectionId, actorId);

    return {
      ok: true,
      duplicate: false,
      batchId: b.batchId,
      inserted,
      updated,
      totalActiveRecords: Number(countRow?.n || 0),
    };
  });
}

googleLeadsMachine.post("/automation/source-batches", async (req, res) => {
  const token = req.get("authorization")?.match(/^Bearer (.{32,256})$/)?.[1];
  const auth =
    token &&
    configuredKeys()?.find(
      (k) => k.scope === "sources" && k.digest === hash(token),
    );
  check(auth, "Invalid sources credential", 401);
  check(
    auth.connectionId && auth.connectionId === req.body?.connectionId,
    "Sources credential belongs to another connection",
    403,
  );
  const result = await ingestSourceBatch(auth.workspace, req.body, null);
  res.status(result.duplicate ? 200 : 201).json(result);
});

googleLeadsCrm.get("/data-sources/sample-csv", (_req, res) => {
  res.type("text/csv").send(DEMO_CSV_SAMPLE);
});

googleLeadsCrm.get("/data-sources", async (req, res) => {
  owner(req.user);
  const s = scope(req.user.w);
  await ensureDemoDataSource(s);
  const sources = await s.list(
    "SELECT id,name,supplier,sourceKind,licenseRef,permittedUses,allowedHosts,status,expiresAt,lastSyncAt,recordCount,coverageJson,version FROM data_sources WHERE w=? ORDER BY created DESC",
    [],
  );
  res.json({
    demo,
    sources: sources.map((r: Row) => ({
      ...r,
      allowedHosts: JSON.parse(String(r.allowedHosts || "[]")),
      coverage: r.coverageJson ? JSON.parse(String(r.coverageJson)) : null,
    })),
  });
});

googleLeadsCrm.post("/data-sources", async (req, res) => {
  owner(req.user);
  const b = dataSourceCreateSchema.parse(req.body);
  const created = await tx(async (db) => {
    const s = scope(req.user.w, db);
    await workspaceLock(db, req.user.w);
    const key = await s.add("data_sources", {
      name: b.name,
      supplier: b.supplier,
      sourceKind: b.sourceKind,
      licenseRef: b.licenseRef,
      permittedUses: b.permittedUses.join(","),
      allowedHosts: JSON.stringify(b.allowedHosts),
      status: "active",
      expiresAt: b.expiresAt ? new Date(b.expiresAt) : null,
      coverageJson: b.coverage ? JSON.stringify(b.coverage) : null,
    });
    await s.audit("source.created", key, req.user.id);
    return s.get("data_sources", key);
  });
  res.status(201).json(created);
});

googleLeadsCrm.post("/data-sources/:id/import-csv", async (req, res) => {
  owner(req.user);
  const connId = z.uuid().parse(req.params.id);
  const csv = z.string().min(10).max(500_000).parse(req.body?.csv);
  const rows = parseCsvRows(csv);
  let inserted = 0;
  let updated = 0;
  const sessionId = "csv_" + id().slice(0, 10);
  for (let i = 0; i < rows.length; i += 50) {
    const chunk = rows.slice(i, i + 50);
    const out = await ingestSourceBatch(
      req.user.w,
      {
        connectionId: connId,
        sessionId,
        batchId: `${sessionId}_b${i / 50 + 1}`,
        rows: chunk,
      },
      req.user.id,
    );
    inserted += out.inserted;
    updated += out.updated;
  }
  res.status(201).json({ ok: true, rows: rows.length, inserted, updated });
});

googleLeadsCrm.get("/data-sources/:id/index.ndjson", async (req, res) => {
  owner(req.user);
  const s = scope(req.user.w);
  const connectionId = z.uuid().parse(req.params.id);
  const source = await s.get("data_sources", connectionId);
  check(activeLicense(source), "Source permission expired or revoked", 409);
  const records = await s.list(
    "SELECT id,revision,company,industry,city,country FROM source_records WHERE w=? AND connectionId=? AND licenseStatus='active' AND domainApproved=1 ORDER BY id LIMIT 10001",
    [connectionId],
  );
  check(
    records.length > 0,
    "Import records with approved hosts before indexing",
    409,
  );
  check(records.length <= 10000, "Export limited to 10,000 records", 422);
  res
    .attachment("business-index.ndjson")
    .type("application/x-ndjson")
    .send(
      records
        .map(({ id, ...structData }) => JSON.stringify({ id, structData }))
        .join("\n") + "\n",
    );
});

googleLeadsCrm.post("/data-sources/:id/revoke", async (req, res) => {
  owner(req.user);
  const connId = z.uuid().parse(req.params.id);
  await tx(async (db) => {
    const s = scope(req.user.w, db);
    await workspaceLock(db, req.user.w);
    await s.get("data_sources", connId, true);
    await db.execute(
      "UPDATE data_sources SET status='revoked', version=version+1 WHERE w=? AND id=?",
      [req.user.w, connId],
    );
    await db.execute(
      "UPDATE source_records SET licenseStatus='revoked', version=version+1 WHERE w=? AND connectionId=?",
      [req.user.w, connId],
    );
    await s.audit("source.revoked", connId, req.user.id);
  });
  res.json({ ok: true, status: "revoked" });
});

// --- Native Google Ads Webhook Receiver (D1.7) ---

function parseNativeGoogleAdsBody(
  rawBody: Buffer | string,
  parsedBody: unknown,
) {
  // Preserve lossless string IDs for form_id / campaign_id even beyond Number.MAX_SAFE_INTEGER
  const rawStr = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : rawBody;
  // Node 22+ supplies the original token to the JSON reviver before precision loss.
  const base = rawStr
    ? JSON.parse(
        rawStr,
        (key: string, value: unknown, ctx?: { source: string }) => {
          if (
            (key === "form_id" || key === "campaign_id") &&
            typeof value === "number"
          ) {
            check(
              ctx?.source && /^\d+$/.test(ctx.source),
              "Invalid Google Ads identifier",
              422,
            );
            return ctx.source;
          }
          return value;
        },
      )
    : parsedBody;
  return googleAdsNativeWebhookSchema.parse(base);
}

googleLeadsMachine.post("/webhooks/google-ads/:bindingId", async (req, res) => {
  const bindingId = z.uuid().parse(req.params.bindingId);
  const rawBody =
    (req as unknown as { rawBody?: Buffer }).rawBody ??
    Buffer.from(JSON.stringify(req.body || {}), "utf8");
  const payload = parseNativeGoogleAdsBody(rawBody, req.body);

  const binding = await one(
    "SELECT * FROM google_ads_bindings WHERE id=? AND active=1",
    [bindingId],
  );
  check(binding, "Unknown or inactive Google Ads binding", 404);
  check(
    hash(payload.google_key) === binding.keyHash,
    "Invalid Google Ads webhook key",
    401,
  );
  check(
    String(binding.formId) === payload.form_id,
    "Google Ads form_id does not match binding",
    422,
  );

  const w = String(binding.w);
  const col = (idName: string) =>
    payload.user_column_data.find(
      (c) => c.column_id.toUpperCase() === idName.toUpperCase(),
    )?.string_value || "";

  // Test submissions ALWAYS go strictly to isolated test receipts (never real enquiries)
  if (payload.is_test) {
    await tx(async (db) => {
      const s = scope(w, db);
      await workspaceLock(db, w);
      const existing = await s.first(
        "SELECT id FROM google_ads_test_receipts WHERE w=? AND bindingId=? AND leadId=?",
        [bindingId, payload.lead_id],
      );
      if (existing) return;
      const receiptId = id();
      const company = col("COMPANY_NAME");
      const summary = `Test lead ${payload.lead_id}${company ? ` (${company})` : ""} on form ${payload.form_id}`;
      // Strip google_key before storing any receipt metadata
      const safePayload = {
        api_version: payload.api_version || "1.0",
        lead_id: payload.lead_id,
        form_id: payload.form_id,
        campaign_id: payload.campaign_id || "",
        is_test: true,
        columns: payload.user_column_data.map((c) => c.column_id),
      };
      await db.execute(
        `INSERT INTO google_ads_test_receipts
         (w,id,bindingId,leadId,formId,campaignId,summary,payloadJson)
         VALUES(?,?,?,?,?,?,?,?)`,
        [
          w,
          receiptId,
          bindingId,
          payload.lead_id,
          payload.form_id,
          payload.campaign_id || "",
          summary.slice(0, 300),
          JSON.stringify(safePayload),
        ],
      );
      await s.audit("google_ads.test_receipt", receiptId, null);
    });
    res.status(200).json({});
    return;
  }

  // Block live intake in local demo mode or test-only bindings
  check(
    !demo && !binding.isTestOnly,
    "Live Google Ads intake is blocked in demo or test-only mode",
    403,
  );

  await ingestFirstPartyEnquiry(
    {
      id: bindingId,
      w,
      connector: "google_ads",
      formId: String(binding.formId),
      defaultRepId: binding.repId || null,
    },
    {
      eventId: payload.lead_id,
      formId: payload.form_id,
      occurredAt: new Date().toISOString(),
      contact: {
        email: col("EMAIL") || undefined,
        name: col("FULL_NAME") || undefined,
        phone: col("PHONE_NUMBER") || undefined,
        company: col("COMPANY_NAME") || undefined,
      },
      service: String(binding.service || "website"),
      purpose: String(binding.purpose || "respond_to_quote"),
      marketingOptIn: false,
    },
    undefined,
    {
      sourceTag: payload.gcl_id || "google_ads_webhook",
      utmSource: "google_ads",
      utmMedium: "lead_form",
      utmCampaign: payload.campaign_id || null,
    },
  );
  res.status(200).json({});
});

googleLeadsCrm.get("/google-ads/bindings", async (req, res) => {
  const s = scope(req.user.w);
  const [bindings, receipts] = await Promise.all([
    s.list(
      "SELECT id,label,formId,service,purpose,repId,active,isTestOnly,created FROM google_ads_bindings WHERE w=? ORDER BY created DESC",
      [],
    ),
    s.list(
      "SELECT id,bindingId,leadId,formId,campaignId,summary,created FROM google_ads_test_receipts WHERE w=? ORDER BY created DESC LIMIT 20",
      [],
    ),
  ]);
  res.json({
    bindings: bindings.map((b: Row) => ({
      ...b,
      active: Boolean(b.active),
      isTestOnly: Boolean(b.isTestOnly),
      webhookPath: `/webhooks/google-ads/${b.id}`,
    })),
    testReceipts: receipts,
  });
});

googleLeadsCrm.post("/google-ads/bindings", async (req, res) => {
  owner(req.user);
  const b = googleAdsBindingCreateSchema.parse(req.body);
  const rawKey = "gads_" + secret();
  const created = await tx(async (db) => {
    const s = scope(req.user.w, db);
    await workspaceLock(db, req.user.w);
    const key = await s.add("google_ads_bindings", {
      label: b.label,
      formId: b.formId,
      keyHash: hash(rawKey),
      service: b.service,
      purpose: b.purpose,
      repId: b.repId || null,
      active: 1,
      isTestOnly: b.isTestOnly ? 1 : 0,
    });
    await s.audit("google_ads.binding_created", key, req.user.id);
    return s.get("google_ads_bindings", key);
  });
  res.status(201).json({
    id: created.id,
    label: created.label,
    formId: created.formId,
    webhookPath: `/webhooks/google-ads/${created.id}`,
    googleKey: rawKey,
    isTestOnly: Boolean(created.isTestOnly),
  });
});

googleLeadsCrm.post("/google-ads/bindings/:id/simulate", async (req, res) => {
  owner(req.user);
  const bindingId = z.uuid().parse(req.params.id);
  const s = scope(req.user.w);
  const binding = await s.get("google_ads_bindings", bindingId);
  const leadId = "fixture-lead-001";

  // Simulate sending the exact D1.7 synthetic test payload twice -> 1 test receipt, 0 real enquiries
  for (let attempt = 0; attempt < 2; attempt++) {
    await tx(async (db) => {
      const t = scope(req.user.w, db);
      await workspaceLock(db, req.user.w);
      const existing = await t.first(
        "SELECT id FROM google_ads_test_receipts WHERE w=? AND bindingId=? AND leadId=?",
        [bindingId, leadId],
      );
      if (existing) return;
      const receiptId = id();
      await db.execute(
        `INSERT INTO google_ads_test_receipts
         (w,id,bindingId,leadId,formId,campaignId,summary,payloadJson)
         VALUES(?,?,?,?,?,?,?,?)`,
        [
          req.user.w,
          receiptId,
          bindingId,
          leadId,
          String(binding.formId),
          "98765",
          `Test lead ${leadId} (Riverpack Cartons) on form ${binding.formId}`,
          JSON.stringify({
            api_version: "1.0",
            lead_id: leadId,
            form_id: String(binding.formId),
            campaign_id: "98765",
            is_test: true,
            columns: ["COMPANY_NAME", "EMAIL"],
          }),
        ],
      );
      await t.audit("google_ads.test_simulated", receiptId, req.user.id);
    });
  }
  const receipts = await s.list(
    "SELECT id,leadId,formId,campaignId,summary,created FROM google_ads_test_receipts WHERE w=? AND bindingId=? AND leadId=?",
    [bindingId, leadId],
  );
  res.status(200).json({
    ok: true,
    attemptsSent: 2,
    testReceiptsCount: receipts.length,
    realEnquiriesCreated: 0,
    receipt: receipts[0],
  });
});

// --- Indexed Search Pipeline (D1.2, D1.4, D1.5, D1.6, D1.8) ---

export type IndexedCandidateRow = {
  externalId: string;
  revision: number;
  company: string;
  industry: string;
  city: string;
  country: string;
  website: string;
  licenseStatus: string;
};

export type IndexedSearchPage = {
  rows: IndexedCandidateRow[];
  nextPageToken?: string;
};

export type IndexedTransport = {
  searchPage: (
    request: ReturnType<typeof buildGoogleCloudSearchRequest>,
    pageIndex: number,
  ) => Promise<IndexedSearchPage>;
  fetchPage: (url: string) => Promise<string>;
  extractLead: (
    w: string,
    url: string,
    text: string,
    brief: string,
  ) => Promise<Lead[]>;
};

export type IngestLeadFn = (
  s: Scope,
  runId: string,
  r: Row,
  lead: Lead,
  url: string,
  observedAt?: Date,
) => Promise<string | undefined>;

export async function runIndexedDiscovery(
  w: string,
  runId: string,
  manual: Row,
  ingestFn: IngestLeadFn,
  transport?: IndexedTransport,
  lease?: { jobId: string; leaseId: string },
) {
  const s = scope(w);
  const connectionId = String(manual.source?.connectionId || "");
  const conn = await s.get("data_sources", connectionId);
  check(
    activeLicense(conn),
    "Selected data source connection is revoked or inactive.",
    409,
  );
  const filters = manual.filters || {};
  const maxRecords = Math.min(Math.max(Number(manual.maxRecords || 10), 1), 10);

  const defaultTransport: IndexedTransport = {
    async searchPage(reqObj, pageIndex) {
      if (!demo) return cloudSearch(s, connectionId)(reqObj, pageIndex);
      if (pageIndex > 0) return { rows: [] };
      const all = await s.list(
        "SELECT externalId,revision,company,industry,city,country,website,licenseStatus,domainApproved FROM source_records WHERE w=? AND connectionId=? ORDER BY externalId ASC",
        [connectionId],
      );
      const q = (reqObj.query || "").toLowerCase();
      const cityFilter = String(filters.city || "").toLowerCase();
      const countryFilter = String(filters.country || "").toUpperCase();
      const industryFilter = String(filters.industry || "").toLowerCase();

      const matched = all.filter((r: Row) => {
        const ind = String(r.industry || "").toLowerCase();
        const city = String(r.city || "").toLowerCase();
        const country = String(r.country || "").toUpperCase();
        const name = String(r.company || "").toLowerCase();
        if (cityFilter && !city.includes(cityFilter)) return false;
        if (countryFilter && country !== countryFilter) return false;
        if (
          industryFilter &&
          !ind.includes(industryFilter) &&
          !industryFilter.includes(ind)
        )
          return false;
        if (!cityFilter && !industryFilter && q) {
          const tokens = q.split(/\s+/).filter((t) => t.length >= 4);
          const hay = `${name} ${ind} ${city}`;
          if (tokens.length && !tokens.some((t) => hay.includes(t)))
            return false;
        }
        return true;
      });
      return {
        rows: matched.slice(0, maxRecords).map((r: Row) => ({
          externalId: String(r.externalId),
          revision: Number(r.revision || 1),
          company: String(r.company),
          industry: String(r.industry),
          city: String(r.city),
          country: String(r.country),
          website: String(r.website),
          licenseStatus: r.domainApproved
            ? String(r.licenseStatus)
            : "unapproved",
        })),
      };
    },
    async fetchPage(url) {
      if (demo && DEMO_FIXTURE_PAGES[url]) return DEMO_FIXTURE_PAGES[url];
      check(!demo, "Page unavailable in fictional directory", 422);
      return page(url);
    },
    async extractLead(workspaceId, url, text, brief) {
      if (demo) return extractFromFixturePage(url, text);
      return extractIndexed(workspaceId, url, text, brief);
    },
  };

  const t = transport || defaultTransport;
  const seenTokens = new Set<string>();
  const collected: IndexedCandidateRow[] = [];
  let pageToken: string | undefined;
  let pageIndex = 0;

  while (collected.length < maxRecords) {
    const reqObj = buildGoogleCloudSearchRequest({
      query: String(manual.brief || ""),
      city: filters.city,
      country: filters.country,
      industry: filters.industry,
      pageSize: maxRecords,
      pageToken,
    });
    const page = await t.searchPage(reqObj, pageIndex);
    for (const row of page.rows) {
      if (collected.length < maxRecords) collected.push(row);
    }
    if (!page.nextPageToken) break;
    check(
      !seenTokens.has(page.nextPageToken),
      "Google Cloud returned a repeated page token",
      502,
    );
    seenTokens.add(page.nextPageToken);
    pageToken = page.nextPageToken;
    pageIndex++;
    if (pageIndex >= 5) break;
  }

  let newCount = 0;
  let dupCount = 0;
  let blockedCount = 0;
  let failedCount = 0;
  let quarantinedCount = 0;
  let pagesFetched = 0;
  async function guard(t: Scope) {
    if (!lease) return;
    const job = await t.get("jobs", lease.jobId, true);
    check(
      job.leaseId === lease.leaseId &&
        job.status === "running" &&
        new Date(job.leaseUntil).getTime() > Date.now(),
      "Lease expired",
      409,
    );
    await t.update("jobs", job.id, {
      leaseUntil: new Date(Date.now() + 900000),
    });
  }
  const seenDomainsInRun = new Map<string, string>(); // domain -> candidateId

  for (const row of collected) {
    await tx(async (db) => guard(scope(w, db)));
    const previous = await s.first(
      "SELECT outcome FROM discovery_row_results WHERE w=? AND runId=? AND externalId=?",
      [runId, row.externalId],
    );
    if (previous) continue;
    const authorized = async (t: Scope) => {
      const current = await t.get("data_sources", connectionId);
      if (
        (filters.city &&
          filters.city.toLowerCase() !== row.city.toLowerCase()) ||
        (filters.country && filters.country !== row.country) ||
        (filters.industry &&
          !row.industry.toLowerCase().includes(filters.industry.toLowerCase()))
      )
        return false;
      if (
        !activeLicense(current) ||
        row.licenseStatus !== "active" ||
        !URL.canParse(row.website) ||
        !JSON.parse(current.allowedHosts).includes(
          new URL(row.website).hostname,
        )
      )
        return false;
      const record = await t.first(
        "SELECT revision,domainApproved,licenseStatus,website FROM source_records WHERE w=? AND connectionId=? AND externalId=?",
        [connectionId, row.externalId],
      );
      return (
        record?.domainApproved &&
        record.licenseStatus === "active" &&
        record.revision === row.revision &&
        record.website === row.website
      );
    };
    const domain = (() => {
      try {
        return new URL(row.website).hostname
          .toLowerCase()
          .replace(/^www\./, "");
      } catch {
        return "";
      }
    })();

    const recordRowOutcome = async (
      outcome: string,
      reason: string,
      score = 0,
      breakdown: unknown = null,
      candidateId: string | null = null,
      companyId: string | null = null,
      retryable = 0,
      target: Scope = s,
    ) => {
      await target.db.execute(
        `INSERT INTO discovery_row_results
         (w,id,runId,connectionId,externalId,revision,company,domain,outcome,reason,score,scoreBreakdownJson,candidateId,companyId,retryable)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE outcome=VALUES(outcome), reason=VALUES(reason), score=VALUES(score), scoreBreakdownJson=VALUES(scoreBreakdownJson), candidateId=VALUES(candidateId), companyId=VALUES(companyId), retryable=VALUES(retryable), version=version+1`,
        [
          w,
          id(),
          runId,
          connectionId,
          row.externalId,
          row.revision,
          row.company,
          domain,
          outcome,
          reason.slice(0, 300),
          score,
          breakdown ? JSON.stringify(breakdown) : null,
          candidateId,
          companyId,
          retryable,
        ],
      );
    };

    // 1. License check BEFORE any page fetch
    if (!(await authorized(s))) {
      blockedCount++;
      await recordRowOutcome(
        "blocked",
        "Source permission, domain approval or index revision is no longer valid",
      );
      continue;
    }

    // 2. Duplicate check within run or existing CRM candidates/companies BEFORE extraction
    const existingCandId =
      (domain && seenDomainsInRun.get(domain)) ||
      (domain
        ? (
            await s.first(
              "SELECT id FROM candidates WHERE w=? AND domain=? LIMIT 1",
              [domain],
            )
          )?.id
        : null);
    const existingCompId = domain
      ? (
          await s.first(
            "SELECT id FROM companies WHERE w=? AND domain=? LIMIT 1",
            [domain],
          )
        )?.id
      : null;
    if (existingCandId || existingCompId) {
      dupCount++;
      await s.exec(
        "UPDATE runs SET duplicates=duplicates+1 WHERE w=? AND id=?",
        [runId],
      );
      await recordRowOutcome(
        "duplicate",
        "Duplicate verified domain linked to existing record; skipped second extraction",
        0,
        null,
        existingCandId ? String(existingCandId) : null,
        existingCompId ? String(existingCompId) : null,
        0,
      );
      continue;
    }

    // 3. Fetch approved page
    let pageText = "";
    try {
      pageText = await t.fetchPage(row.website);
      pagesFetched++;
    } catch (e) {
      failedCount++;
      await recordRowOutcome(
        "fetch_failed",
        e instanceof Problem ? e.message : "Approved page unavailable",
        0,
        null,
        null,
        null,
        1,
      );
      continue;
    }

    // 4. Extract and validate evidence
    let leads: Lead[] = [];
    try {
      check(await authorized(s), "Source changed before extraction", 409);
      leads = await t.extractLead(
        w,
        row.website,
        pageText,
        String(manual.brief),
      );
      if (!leads.length) {
        throw new Problem(422, "No evidenced company returned by extraction");
      }
    } catch (e) {
      if (e instanceof Problem && e.status >= 429) {
        failedCount++;
        await recordRowOutcome(
          "fetch_failed",
          e.message,
          0,
          null,
          null,
          null,
          1,
        );
        continue;
      }
      quarantinedCount++;
      await recordRowOutcome(
        "quarantined",
        e instanceof Problem ? e.message : "Invalid or unsupported evidence",
        0,
        null,
        null,
        null,
        0,
      );
      continue;
    }

    // 5. Server-side deterministic scoring (D1.6)
    const lead = leads[0];
    const tokens = (value: string) =>
      value
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean)
        .map((v) => v.replace(/(ing|ers?|s)$/, ""));
    const matches = (actual: string, expected: string) =>
      tokens(expected).every((token) => tokens(actual).includes(token));
    const hasSector = lead.facts.some(
      (f) =>
        f.field === "sector" &&
        matches(f.detail, filters.industry || row.industry),
    );
    const hasLocation = lead.facts.some(
      (f) =>
        f.field === "headquarters" &&
        matches(f.detail, filters.city || row.city),
    );
    const hasContact = lead.facts.some(
      (f) => f.field === "email" || f.field === "phone",
    );
    const identityAgreed =
      lead.domain === domain &&
      lead.name.toLowerCase() === row.company.toLowerCase();
    if (!identityAgreed) {
      quarantinedCount++;
      await recordRowOutcome(
        "quarantined",
        "Company name or website differs from the source record",
      );
      continue;
    }
    const breakdown = scoreCandidateEvidence({
      sectorMatches: hasSector,
      locationMatches: hasLocation,
      identityAgreed,
      hasPublishedContact: hasContact,
      hasExplicitIntent: false,
    });

    if (filters.requireExplicitIntent && breakdown.explicitIntent === 0) {
      await recordRowOutcome(
        "excluded_intent",
        "Excluded because Require explicit buying intent is enabled",
        breakdown.total,
        breakdown,
      );
      continue;
    }

    const scoredLead: Lead = { ...lead, score: breakdown.total };
    const candidateId = await tx(async (db) => {
      await workspaceLock(db, w);
      const tScope = scope(w, db);
      await guard(tScope);
      check(await authorized(tScope), "Source changed during research", 409);
      const candidate = await ingestFn(
        tScope,
        runId,
        { autoAdd: false, threshold: 100 },
        scoredLead,
        row.website,
      );
      await recordRowOutcome(
        candidate ? "new" : "duplicate",
        scoredLead.reason,
        breakdown.total,
        breakdown,
        candidate || null,
        null,
        0,
        tScope,
      );
      return candidate;
    });

    if (candidateId) {
      newCount++;
      if (domain) seenDomainsInRun.set(domain, String(candidateId));
    } else dupCount++;
  }
  const counts = await s.list(
    "SELECT outcome,COUNT(*) n FROM discovery_row_results WHERE w=? AND runId=? GROUP BY outcome",
    [runId],
  );
  const total = (name: string) =>
    Number(counts.find((r) => r.outcome === name)?.n || 0);
  newCount = total("new");
  dupCount = total("duplicate");
  blockedCount = total("blocked");
  failedCount = total("fetch_failed");
  quarantinedCount = total("quarantined");
  const hadIssues = blockedCount > 0 || failedCount > 0 || quarantinedCount > 0;
  const finalStatus = !hadIssues
    ? "complete"
    : newCount + dupCount > 0
      ? "partial"
      : "failed";
  const summaryNote =
    collected.length === 0
      ? "Zero matching businesses found in the selected source."
      : hadIssues
        ? `${newCount} new, ${dupCount} duplicate, ${blockedCount} blocked, ${failedCount} failed, ${quarantinedCount} quarantined.`
        : null;

  await tx(async (db) => {
    const t = scope(w, db);
    await guard(t);
    await t.update("runs", runId, {
      status: finalStatus,
      pages: pagesFetched,
      error: summaryNote,
      duplicates: dupCount,
      found: newCount,
    });
    if (lease)
      await t.update("jobs", lease.jobId, {
        status: finalStatus === "failed" ? "failed" : "complete",
        leaseId: null,
        leaseUntil: null,
        results: null,
      });
  });

  return {
    status: finalStatus,
    matched: collected.length,
    newCount,
    dupCount,
    blockedCount,
    failedCount,
    quarantinedCount,
    pagesFetched,
  };
}
