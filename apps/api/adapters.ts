import { Router } from "express";
import { z } from "zod";
import {
  approvedImportSchema,
  channelCatalog,
  connectorCreateSchema,
  connectorFormMapSchema,
  googleAdsLeadSchema,
  linkedinLeadSchema,
  metaLeadSchema,
  qrEventLeadSchema,
  taggedWebsiteEnquirySchema,
  type AdapterConnector,
} from "../../packages/shared/index";
import { check, hash, one, scope, secret, tx, type Row } from "./db";
import { editor, owner } from "./auth";
import { ingestFirstPartyEnquiry, type IntakeAttribution } from "./intake";

function normalizeGoogleAdsLead(raw: unknown, formMap: Row) {
  const g = googleAdsLeadSchema.parse(raw);
  const col = (idName: string) =>
    g.user_column_data.find(
      (c) => c.column_id.toUpperCase() === idName.toUpperCase(),
    )?.string_value || "";
  const payload = {
    eventId: g.lead_id,
    formId: g.form_id,
    occurredAt: g.occurred_at || new Date().toISOString(),
    contact: {
      email: col("EMAIL") || undefined,
      name: col("FULL_NAME") || undefined,
      phone: col("PHONE_NUMBER") || undefined,
      company: col("COMPANY_NAME") || undefined,
    },
    service: String(formMap.service),
    purpose: String(formMap.purpose),
    marketingOptIn: g.marketing_opt_in,
  };
  const attribution: IntakeAttribution = {
    sourceTag: g.gcl_id || null,
    utmSource: "google_ads",
    utmMedium: "lead_form",
    utmCampaign: g.campaign_id || null,
  };
  return { payload, attribution, formId: g.form_id };
}

function normalizeMetaLead(raw: unknown, formMap: Row) {
  const m = metaLeadSchema.parse(raw);
  const field = (name: string) =>
    m.field_data.find((f) => f.name.toLowerCase() === name.toLowerCase())
      ?.values[0] || "";
  const occurredAt =
    typeof m.created_time === "number"
      ? new Date(m.created_time * 1000).toISOString()
      : m.created_time;
  const payload = {
    eventId: m.leadgen_id,
    formId: m.form_id,
    occurredAt,
    contact: {
      email: field("email") || undefined,
      name: field("full_name") || undefined,
      phone: field("phone_number") || undefined,
      company: field("company_name") || undefined,
    },
    service: String(formMap.service),
    purpose: String(formMap.purpose),
    marketingOptIn: m.marketing_opt_in,
  };
  const attribution: IntakeAttribution = {
    sourceTag: m.ad_id || m.platform,
    utmSource: m.platform,
    utmMedium: "lead_ads",
    utmCampaign: m.campaign_id || null,
  };
  return { payload, attribution, formId: m.form_id };
}

function normalizeTaggedWebsite(raw: unknown) {
  const t = taggedWebsiteEnquirySchema.parse(raw);
  const payload = {
    eventId: t.eventId,
    formId: t.formId,
    occurredAt: t.occurredAt,
    contact: t.contact,
    service: t.service,
    purpose: t.purpose,
    marketingOptIn: t.marketingOptIn,
  };
  const attribution: IntakeAttribution = {
    sourceTag: t.sourceTag || null,
    utmSource: t.utmSource,
    utmMedium: t.utmMedium || "website",
    utmCampaign: t.utmCampaign || null,
  };
  return { payload, attribution, formId: t.formId };
}

function normalizeLinkedInLead(raw: unknown, formMap: Row) {
  const li = linkedinLeadSchema.parse(raw);
  const ans = (qid: string) =>
    li.answers.find((a) => a.questionId.toLowerCase() === qid.toLowerCase())
      ?.answerValue || "";
  const payload = {
    eventId: li.leadId,
    formId: li.formId,
    occurredAt: li.submittedAt,
    contact: {
      email: ans("email") || undefined,
      name: ans("full_name") || ans("name") || undefined,
      phone: ans("phone") || ans("phone_number") || undefined,
      company: ans("company") || ans("company_name") || undefined,
    },
    service: String(formMap.service),
    purpose: String(formMap.purpose),
    marketingOptIn: li.marketingOptIn,
  };
  const attribution: IntakeAttribution = {
    sourceTag: li.campaignId || "linkedin_lead_gen",
    utmSource: "linkedin",
    utmMedium: "lead_sync",
    utmCampaign: li.campaignId || null,
  };
  return { payload, attribution, formId: li.formId };
}

function normalizeQrEventLead(raw: unknown, formMap: Row) {
  const q = qrEventLeadSchema.parse(raw);
  const payload = {
    eventId: q.eventId,
    formId: q.qrCampaignId,
    occurredAt: q.scannedAt,
    contact: q.contact,
    service: String(formMap.service),
    purpose: q.purpose || String(formMap.purpose),
    marketingOptIn: q.marketingOptIn,
  };
  const attribution: IntakeAttribution = {
    sourceTag: q.venue || q.qrCampaignId,
    utmSource: "qr_event",
    utmMedium: "offline_qr",
    utmCampaign: q.qrCampaignId,
  };
  return { payload, attribution, formId: q.qrCampaignId };
}

async function resolveConnectorForm(
  w: string,
  connector: AdapterConnector,
  externalFormId: string,
) {
  const formMap = await scope(w).first(
    "SELECT * FROM connector_form_maps WHERE w=? AND connector=? AND externalFormId=? AND active=1",
    [connector, externalFormId],
  );
  check(formMap, "Unknown form mapping for connector", 404);
  return formMap;
}

async function ingestAdapterLead(
  account: Row,
  connector: AdapterConnector,
  rawBody: unknown,
) {
  check(
    account.status === "active",
    `Connector ${connector} is paused (${account.status})`,
    503,
  );
  const w = String(account.w);
  let formId = "";
  let payload: unknown;
  let attribution: IntakeAttribution;
  let defaultRepId: string | null = null;

  if (connector === "google_ads") {
    const pre = googleAdsLeadSchema.parse(rawBody);
    check(
      !pre.is_test,
      "Use the isolated Google Ads test receiver for test leads",
      422,
    );
    const map = await resolveConnectorForm(w, connector, pre.form_id);
    const norm = normalizeGoogleAdsLead(pre, map);
    formId = norm.formId;
    payload = norm.payload;
    attribution = norm.attribution;
    defaultRepId = map.defaultRepId || null;
  } else if (connector === "meta_lead_ads") {
    const pre = metaLeadSchema.parse(rawBody);
    const map = await resolveConnectorForm(w, connector, pre.form_id);
    const norm = normalizeMetaLead(pre, map);
    formId = norm.formId;
    payload = norm.payload;
    attribution = norm.attribution;
    defaultRepId = map.defaultRepId || null;
  } else if (connector === "linkedin_lead_sync") {
    const pre = linkedinLeadSchema.parse(rawBody);
    const map = await resolveConnectorForm(w, connector, pre.formId);
    const norm = normalizeLinkedInLead(pre, map);
    formId = norm.formId;
    payload = norm.payload;
    attribution = norm.attribution;
    defaultRepId = map.defaultRepId || null;
  } else if (connector === "qr_event") {
    const pre = qrEventLeadSchema.parse(rawBody);
    const map = await resolveConnectorForm(w, connector, pre.qrCampaignId);
    const norm = normalizeQrEventLead(pre, map);
    formId = norm.formId;
    payload = norm.payload;
    attribution = norm.attribution;
    defaultRepId = map.defaultRepId || null;
  } else {
    const pre = taggedWebsiteEnquirySchema.parse(rawBody);
    const map = await resolveConnectorForm(w, connector, pre.formId);
    const norm = normalizeTaggedWebsite(pre);
    formId = norm.formId;
    payload = norm.payload;
    attribution = norm.attribution;
    defaultRepId = map.defaultRepId || null;
  }

  return ingestFirstPartyEnquiry(
    {
      id: account.id,
      w,
      connector,
      formId,
      defaultRepId,
    },
    payload,
    async (s) => {
      const current = await s.get("connector_accounts", account.id, true);
      check(
        current.status === "active" &&
          current.secretHash === account.secretHash &&
          (!account.syncLease || account.syncLease === current.syncLease),
        "Connector changed during intake",
        409,
      );
    },
    attribution,
  );
}

export async function reconcileConnector(
  w: string,
  connector: AdapterConnector,
  fetcher: (
    cursor: string | null,
  ) => Promise<{ items: unknown[]; nextCursor: string | null }>,
  lease?: string,
) {
  const s = scope(w);
  const account = await s.first(
    "SELECT * FROM connector_accounts WHERE w=? AND connector=?",
    [connector],
  );
  check(account, "Connector not configured", 404);
  if (account.status !== "active") {
    return {
      paused: true,
      status: String(account.status),
      recovered: 0,
      duplicates: 0,
      quarantined: 0,
      nextCursor: account.lastCursor || null,
    };
  }

  const checkCurrent = async (sc: ReturnType<typeof scope>) => {
    const current = await sc.get("connector_accounts", account.id, true);
    check(
      current.status === "active" &&
        current.version === account.version &&
        (!lease || current.syncLease === lease),
      "Connector changed during sync",
      409,
    );
  };
  if (lease) check(account.syncLease === lease, "Lease expired", 409);
  let batch: { items: unknown[]; nextCursor: string | null };
  try {
    batch = await fetcher(account.lastCursor || null);
  } catch (e) {
    const err = e as { status?: number; code?: string; message?: string };
    const isAuthFailure =
      err.status === 401 ||
      err.status === 403 ||
      err.code === "TOKEN_REVOKED" ||
      /revoked|unauthorized|invalid_grant/i.test(String(err.message || ""));
    if (isAuthFailure) {
      await tx(async (db) => {
        const sc = scope(w, db);
        await checkCurrent(sc);
        await sc.update("connector_accounts", account.id, {
          status: "paused_auth",
          healthMessage: "Token revoked — connector paused; reconnect required",
          lastErrorAt: new Date(),
        });
        await sc.audit("connector.paused_auth", account.id, null);
      });
      return {
        paused: true,
        status: "paused_auth",
        recovered: 0,
        duplicates: 0,
        quarantined: 0,
        nextCursor: account.lastCursor || null,
      };
    }
    throw e;
  }

  let recovered = 0;
  let duplicates = 0;
  let quarantined = 0;
  for (const rawItem of batch.items) {
    const res = await ingestAdapterLead(account, connector, rawItem);
    if (res.statusCode === 201) recovered++;
    else if (res.statusCode === 200) duplicates++;
    else if (res.statusCode === 409) quarantined++;
  }

  const nextCursor = batch.nextCursor ?? account.lastCursor ?? null;
  await tx(async (db) => {
    const sc = scope(w, db);
    await checkCurrent(sc);
    await sc.update("connector_accounts", account.id, {
      lastCursor: nextCursor,
      lastSyncAt: new Date(),
      healthMessage: quarantined
        ? "Quarantined submissions need review"
        : "Healthy",
    });
    await sc.audit("connector.reconciled", account.id, null);
  });

  return {
    paused: false,
    status: "active",
    recovered,
    duplicates,
    quarantined,
    nextCursor,
  };
}

async function authenticateConnector(
  connector: AdapterConnector,
  authHeader: string | undefined,
) {
  const token = authHeader?.match(/^Bearer (.{32,256})$/)?.[1];
  check(token, "Invalid connector credentials", 401);
  const account = await one(
    "SELECT * FROM connector_accounts WHERE connector=? AND secretHash=?",
    [connector, hash(token)],
  );
  check(account, "Invalid connector credentials", 401);
  return account;
}

export const adaptersMachine = Router();
for (const [path, connector] of [
  ["/intake/google-ads", "google_ads"],
  ["/intake/meta-leads", "meta_lead_ads"],
  ["/intake/website-tagged", "tagged_website"],
  ["/intake/linkedin-leads", "linkedin_lead_sync"],
  ["/intake/qr-event", "qr_event"],
] as const) {
  adaptersMachine.post(path, async (req, res) => {
    const account = await authenticateConnector(
      connector,
      req.get("Authorization"),
    );
    const body = (
      req.body && typeof req.body === "object" ? req.body : {}
    ) as Row;
    const supplied = [
      body.workspaceId,
      body.workspace,
      body.w,
      req.get("x-workspace-id"),
    ].filter((v) => v !== undefined && v !== null && String(v).trim() !== "");
    for (const val of supplied) {
      check(String(val) === String(account.w), "Conflicting workspace ID", 403);
    }
    const result = await ingestAdapterLead(account, connector, body);
    res.status(result.statusCode).json(result.body);
  });
}

export const adaptersCrm = Router();

adaptersCrm.get("/connectors", async (req, res) => {
  const s = scope(req.user.w);
  const [connectors, formMaps] = await Promise.all([
    s.list(
      "SELECT id,connector,label,status,healthMessage,lastCursor,lastSyncAt,lastErrorAt,nextSyncAt,syncErrors,created,version FROM connector_accounts WHERE w=? ORDER BY connector ASC",
    ),
    s.list(
      "SELECT id,connector,externalFormId,service,purpose,defaultRepId,active,created,version FROM connector_form_maps WHERE w=? ORDER BY created DESC",
    ),
  ]);
  res.json({ connectors, formMaps });
});

adaptersCrm.post("/connectors", async (req, res) => {
  owner(req.user);
  const parsed = connectorCreateSchema.parse(req.body);
  const token = secret();
  const idOut = await tx(async (db) => {
    const s = scope(req.user.w, db);
    const existing = await s.first(
      "SELECT id FROM connector_accounts WHERE w=? AND connector=?",
      [parsed.connector],
    );
    if (existing) {
      await s.update("connector_accounts", existing.id, {
        label: parsed.label,
        secretHash: hash(token),
        status: "active",
        healthMessage: "Awaiting verification",
        syncLease: null,
        nextSyncAt: null,
      });
      await s.audit("connector.reconnected", existing.id, req.user.id);
      return String(existing.id);
    }
    const cid = await s.add("connector_accounts", {
      connector: parsed.connector,
      label: parsed.label,
      secretHash: hash(token),
      status: "active",
      healthMessage: "Awaiting verification",
      syncLease: null,
      nextSyncAt: null,
      lastCursor: null,
      lastSyncAt: null,
      lastErrorAt: null,
    });
    await s.audit("connector.created", cid, req.user.id);
    return cid;
  });
  res.json({
    id: idOut,
    connector: parsed.connector,
    label: parsed.label,
    token,
  });
});

adaptersCrm.post("/connectors/:id/pause", async (req, res) => {
  owner(req.user);
  const key = z.uuid().parse(req.params.id);
  const mode = z
    .enum(["paused_manual", "paused_auth"])
    .default("paused_manual")
    .parse(req.body?.status);
  await tx(async (db) => {
    const s = scope(req.user.w, db);
    await s.update("connector_accounts", key, {
      status: mode,
      syncLease: null,
      nextSyncAt: null,
      healthMessage:
        mode === "paused_auth"
          ? "Token revoked — connector paused"
          : "Paused by workspace owner",
    });
    await s.audit("connector.paused", key, req.user.id);
  });
  res.json({ ok: true });
});

adaptersCrm.post("/connectors/forms", async (req, res) => {
  owner(req.user);
  const parsed = connectorFormMapSchema.parse(req.body);
  const mapId = await tx(async (db) => {
    const s = scope(req.user.w, db);
    if (parsed.defaultRepId) await s.get("reps", parsed.defaultRepId);
    const existing = await s.first(
      "SELECT id FROM connector_form_maps WHERE w=? AND connector=? AND externalFormId=?",
      [parsed.connector, parsed.externalFormId],
    );
    if (existing) {
      await s.update("connector_form_maps", existing.id, {
        service: parsed.service,
        purpose: parsed.purpose,
        defaultRepId: parsed.defaultRepId || null,
        active: 1,
      });
      await s.audit("connector.form_updated", existing.id, req.user.id);
      return String(existing.id);
    }
    const idNew = await s.add("connector_form_maps", {
      connector: parsed.connector,
      externalFormId: parsed.externalFormId,
      service: parsed.service,
      purpose: parsed.purpose,
      defaultRepId: parsed.defaultRepId || null,
      active: 1,
    });
    await s.audit("connector.form_mapped", idNew, req.user.id);
    return idNew;
  });
  res.json({ id: mapId });
});

adaptersCrm.get("/channels/catalog", (_req, res) => {
  res.json({ channels: channelCatalog });
});

adaptersCrm.post("/enquiries/import", async (req, res) => {
  editor(req.user);
  const parsed = approvedImportSchema.parse(req.body);
  const formId =
    "import_" +
    parsed.sourceName
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "_")
      .slice(0, 60);
  let imported = 0;
  let declined = 0;
  let duplicates = 0;
  let quarantined = 0;
  for (const row of parsed.rows) {
    const result = await ingestFirstPartyEnquiry(
      {
        id: req.user.id,
        w: req.user.w,
        connector: "approved_import",
        formId,
        defaultRepId: null,
      },
      {
        eventId: row.eventId,
        formId,
        occurredAt: row.occurredAt,
        contact: row.contact,
        service: row.service,
        purpose: row.purpose,
        marketingOptIn: row.marketingOptIn,
      },
      undefined,
      {
        sourceTag: parsed.permissionBasis.slice(0, 120),
        utmSource: row.utmSource || "approved_import",
        utmMedium: "manual_import",
        utmCampaign: parsed.sourceName.slice(0, 120),
      },
    );
    if (result.statusCode === 200) duplicates++;
    else if (result.statusCode === 409) quarantined++;
    else if (result.body.status === "declined") declined++;
    else imported++;
  }
  await scope(req.user.w).audit(
    "enquiries.approved_import",
    req.user.w,
    req.user.id,
  );
  res.json({ imported, declined, duplicates, quarantined });
});
