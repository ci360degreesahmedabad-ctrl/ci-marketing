import { Router } from "express";
import { z } from "zod";
import {
  day,
  discoveryFiltersSchema,
  discoverySourceSchema,
  safeUrl,
} from "../../packages/shared/index";
import { allowed, extract, fixture, live } from "./ai";
import { editor, owner, workspaceLock } from "./auth";
import { check, demo, hash, id, Problem, scope, tx, type Row } from "./db";
import { activeLicense, googleBinding } from "./google-search";
import { ensureDemoDataSource } from "./google-leads";
import { ingestFirstPartyEnquiry } from "./intake";
import { configuredKeys, discoveryHook } from "./n8n";

export const discoveryMachine = Router(),
  research = Router();
const search = z
  .object({
    brief: z.string().trim().min(5).max(1200),
    urls: z.array(safeUrl).max(6).optional(),
    google: z.boolean().optional(),
    source: discoverySourceSchema.optional(),
    filters: discoveryFiltersSchema.optional(),
    maxRecords: z.number().int().min(1).max(10).default(10),
    maxPagesPerCompany: z.number().int().min(1).max(2).default(2),
    via: z.enum(["direct", "n8n"]),
  })
  .strict();

async function queue(w: string, runId: string) {
  return tx(async (db) => {
    const s = scope(w, db);
    const run = await s.get("runs", runId, true);
    check(run.discovery?.via === "n8n", "Unknown n8n request", 404);
    if (["queued", "running", "complete", "partial"].includes(run.status))
      return { queued: true, runId, duplicate: true };
    check(
      run.status === "waiting" &&
        Date.now() - new Date(run.created).getTime() < 120000,
      "Request expired",
      409,
    );
    await s.add("jobs", { runId });
    await s.update("runs", runId, { status: "queued" });
    return { queued: true, runId };
  });
}

discoveryMachine.post("/automation/discover", async (req, res) => {
  const token = req.get("authorization")?.match(/^Bearer (.{32,256})$/)?.[1];
  const auth =
    token &&
    configuredKeys()?.find(
      (k) => k.scope === "search" && k.digest === hash(token),
    );
  check(auth, "Invalid search credential", 401);
  res.json(
    await queue(
      auth.workspace,
      z.object({ runId: z.uuid() }).strict().parse(req.body).runId,
    ),
  );
});

research.post("/discovery", async (req, res) => {
  owner(req.user);
  const w = req.user.w,
    input = search.parse(req.body);
  check(
    !input.google,
    "Legacy google:true discovery via Antigravity google_search has been retired. Select an explicit source ({ kind: 'google_cloud_index', connectionId } or { kind: 'direct_urls', urls }).",
    422,
  );
  check(
    demo || live(),
    "Configure Claude and enable paid research before running a live search.",
    503,
  );
  if (input.source && input.urls?.length) {
    throw new Problem(
      422,
      "Do not mix source and top-level urls; use one explicit source.",
    );
  }
  let normalizedSource = input.source;
  if (!normalizedSource) {
    const dedupUrls = [...new Set(input.urls || [])];
    if (demo && !dedupUrls.length)
      dedupUrls.push("https://directory.example/companies");
    check(dedupUrls.length, "Enter at least one approved source", 422);
    if (!demo) dedupUrls.forEach(allowed);
    normalizedSource = { kind: "direct_urls", urls: dedupUrls };
  } else if (normalizedSource.kind === "direct_urls") {
    const dedupUrls = [...new Set(normalizedSource.urls)];
    if (!demo) dedupUrls.forEach(allowed);
    normalizedSource = { kind: "direct_urls", urls: dedupUrls };
  } else if (normalizedSource.kind === "google_cloud_index") {
    const conn = await scope(w).first(
      "SELECT * FROM data_sources WHERE w=? AND id=?",
      [normalizedSource.connectionId],
    );
    check(conn, "Data source connection not found", 404);
    check(
      demo || googleBinding(w, conn.id),
      "Configure GOOGLE_SEARCH_BINDINGS for this data source first.",
      503,
    );
    check(
      activeLicense(conn),
      "Selected data source connection is revoked or inactive",
      409,
    );
  }

  const normalizedPayload = {
    brief: input.brief,
    via: input.via,
    source: normalizedSource,
    urls: normalizedSource.kind === "direct_urls" ? normalizedSource.urls : [],
    filters: input.filters || { services: [], requireExplicitIntent: false },
    maxRecords: input.maxRecords,
    maxPagesPerCompany: input.maxPagesPerCompany,
  };

  const idemKey = (req.get("idempotency-key") || "").trim().slice(0, 160);
  const requestHash = hash(JSON.stringify(normalizedPayload));

  const hook = discoveryHook(w);
  check(
    input.via === "direct" || hook,
    "Configure the workspace discovery webhook and search key.",
    503,
  );
  const created = await tx(async (db) => {
    const space = await workspaceLock(db, w),
      s = scope(w, db);
    check(demo || !space.demo, "Use a live workspace", 403);
    if (idemKey) {
      const existingIdem = await s.first(
        "SELECT runId,requestHash FROM discovery_idempotency WHERE w=? AND actorId=? AND idemKey=?",
        [req.user.id, idemKey],
      );
      if (existingIdem) {
        check(
          existingIdem.requestHash === requestHash,
          "Idempotency-Key reused with different discovery parameters",
          409,
        );
        return { runId: String(existingIdem.runId), duplicate: true };
      }
    }
    check(
      !(await s.first(
        "SELECT id FROM runs WHERE w=? AND ruleId IS NULL AND (status IN ('queued','running') OR (status='waiting' AND created>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 2 MINUTE))) LIMIT 1",
      )),
      "A search is already in progress",
      409,
    );
    const key = await s.add("runs", {
      ruleId: null,
      localDay: day(space.zone),
      status: input.via === "n8n" ? "waiting" : "queued",
      discovery: JSON.stringify(normalizedPayload),
    });
    if (idemKey) {
      await db.execute(
        "INSERT INTO discovery_idempotency(w,id,actorId,idemKey,requestHash,runId) VALUES(?,?,?,?,?,?)",
        [w, id(), req.user.id, idemKey, requestHash, key],
      );
    }
    if (input.via === "direct") await s.add("jobs", { runId: key });
    await s.audit("discovery." + input.via, key, req.user.id);
    return { runId: key, duplicate: false };
  });
  const runId = created.runId;
  if (created.duplicate) {
    const prior = await scope(w).get("runs", runId);
    check(
      !["failed", "waiting"].includes(prior.status),
      prior.error || "Search not yet confirmed",
      409,
    );
    res.status(202).json({ queued: true, runId, duplicate: true });
    return;
  }
  if (input.via === "n8n" && hook) {
    try {
      const r = await fetch(hook.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Discovery-Key": hook.token,
        },
        body: JSON.stringify({ runId }),
        signal: AbortSignal.timeout(20000),
        redirect: "error",
      });
      await r.body?.cancel();
    } catch {
      /* The callback may have committed even if its response was lost. */
    }
    const s = scope(w);
    await s.exec(
      "UPDATE runs SET status='failed',error='n8n did not confirm the search. Check publication and both credentials.' WHERE w=? AND id=? AND status='waiting'",
      [runId],
    );
    const run = await s.get("runs", runId);
    check(run.status !== "failed", run.error || "Search failed", 502);
  }
  res.status(202).json({ queued: true, runId });
});

research.get("/discovery/runs/:id", async (req, res) => {
  const runId = z.uuid().parse(req.params.id);
  const s = scope(req.user.w);
  const run = await s.get("runs", runId);
  const rows = await s.list(
    "SELECT id,externalId,revision,company,domain,outcome,reason,score,scoreBreakdownJson,candidateId,companyId,retryable,created FROM discovery_row_results WHERE w=? AND runId=? ORDER BY created ASC, externalId ASC",
    [runId],
  );
  const byOutcome = rows.reduce((acc: Record<string, number>, r: Row) => {
    const k = String(r.outcome);
    acc[k] = (acc[k] || 0) + 1;
    return acc;
  }, {});
  res.json({
    run,
    counts: {
      matched: rows.length,
      new: byOutcome.new || 0,
      duplicate: byOutcome.duplicate || 0,
      blocked: byOutcome.blocked || 0,
      fetch_failed: byOutcome.fetch_failed || 0,
      quarantined: byOutcome.quarantined || 0,
      excluded_intent: byOutcome.excluded_intent || 0,
    },
    rows: rows.map((r: Row) => ({
      ...r,
      retryable: Boolean(r.retryable),
      scoreBreakdown: r.scoreBreakdownJson
        ? JSON.parse(String(r.scoreBreakdownJson))
        : null,
    })),
  });
});

research.get("/discovery", async (req, res) => {
  const w = req.user.w,
    s = scope(w);
  await ensureDemoDataSource(s);
  const [leads, inbox, latest, settings, forms, counts, dataSources, adsCount] =
    await Promise.all([
      s.list(
        "SELECT * FROM candidates WHERE w=? AND status='review' ORDER BY created DESC,id LIMIT 12",
      ),
      s.list(
        "SELECT e.id,e.companyName,e.contactName,e.service,e.created,e.researchStatus,e.responseDueAt,e.connector,e.nextAction,r.name owner FROM enquiries e LEFT JOIN reps r ON e.w=r.w AND e.repId=r.id WHERE e.w=? AND e.status='open' ORDER BY e.created DESC,e.id LIMIT 12",
      ),
      s.first(
        "SELECT id,created,status,error,found,duplicates,pages,discovery FROM runs WHERE w=? ORDER BY created DESC LIMIT 1",
      ),
      s.first("SELECT autoResearch FROM workspaces WHERE id=?"),
      s.first(
        "SELECT COUNT(*) AS n FROM intake_bindings WHERE w=? AND active=1",
      ),
      s.first(
        "SELECT COUNT(*) AS incoming,COALESCE(SUM(researchStatus='complete'),0) enriched,COALESCE(SUM(researchStatus IN ('queued','running')),0) pending,(SELECT COUNT(*) FROM candidates WHERE w=? AND status='review') review FROM enquiries WHERE w=? AND status='open'",
        [w],
      ),
      s.list(
        "SELECT id,name,supplier,sourceKind,status,expiresAt,permittedUses,lastSyncAt,recordCount,coverageJson FROM data_sources WHERE w=? ORDER BY created ASC",
      ),
      s.first(
        "SELECT COUNT(*) AS n FROM google_ads_bindings WHERE w=? AND active=1",
      ),
    ]);
  res.json({
    leads,
    inbox,
    latest,
    counts,
    forms: forms.n,
    adsBindings: Number(adsCount?.n || 0),
    dataSources: dataSources.map((ds: Row) => ({
      ...ds,
      ready: activeLicense(ds) && (demo || !!googleBinding(w, ds.id)),
      coverage: ds.coverageJson ? JSON.parse(String(ds.coverageJson)) : null,
    })),
    auto: Boolean(settings.autoResearch),
    claude: live(),
    google:
      !demo &&
      dataSources.some((ds) => activeLicense(ds) && !!googleBinding(w, ds.id)),
    n8n: !!discoveryHook(w),
    demo,
    limits: {
      maxDirectUrls: 6,
      maxIndexedRecords: 10,
      maxPagesPerCompany: 1,
    },
    hosts:
      req.user.role === "owner"
        ? (process.env.ALLOWED_HOSTS || "").split(",").filter(Boolean)
        : [],
  });
});

research.post("/discovery/settings", async (req, res) => {
  owner(req.user);
  const auto = z.boolean().parse(req.body?.auto);
  check(!auto || demo || live(), "Configure Claude first", 503);
  await tx(async (db) => {
    const s = scope(req.user.w, db);
    await s.exec(
      "UPDATE workspaces SET autoResearch=" +
        (auto ? "1" : "0") +
        " WHERE id=?",
    );
    await s.audit(
      auto ? "research.enabled" : "research.disabled",
      req.user.w,
      req.user.id,
    );
  });
  res.json({ ok: true });
});

research.post("/discovery/sample", async (req, res) => {
  owner(req.user);
  check(demo, "Demo only", 403);
  const result = await ingestFirstPartyEnquiry(
    {
      w: req.user.w,
      id: id(),
      formId: "demo-website",
      connector: "first_party_form",
      defaultRepId: null,
    },
    {
      formId: "demo-website",
      eventId: id(),
      occurredAt: new Date().toISOString(),
      contact: {
        name: "Mira Shah",
        company: "Westport Demo",
        email: "sales@westportdemo.example",
        website: "https://westportdemo.example",
      },
      service: "Website redesign",
      purpose: "respond_to_quote",
      marketingOptIn: false,
    },
  );
  res.status(result.statusCode).json(result.body);
});

research.post("/enquiries/:id/research", async (req, res) => {
  editor(req.user);
  const w = req.user.w,
    key = z.uuid().parse(req.params.id),
    url = safeUrl.optional().parse(req.body?.website || undefined);
  check(demo || live(), "Configure Claude first", 503);
  if (url && !demo) allowed(url);
  await tx(async (db) => {
    const s = scope(w, db),
      e = await s.get("enquiries", key, true);
    check(
      e.status === "open" &&
        !["suppressed", "withdrawn"].includes(e.permissionStatus),
      "Enquiry is closed",
      409,
    );
    check(
      !["queued", "running"].includes(e.researchStatus),
      "Research already queued",
      409,
    );
    const host = url
      ? new URL(url).hostname
      : e.researchHost || e.contactEmail.split("@")[1];
    check(host, "Add a company website", 422);
    await s.update("enquiries", key, {
      researchHost: host,
      researchStatus: "queued",
      researchData: null,
      researchTries: 0,
      researchLease: null,
    });
    await s.audit("research.requested", key, req.user.id);
  });
  res.status(202).json({ queued: true });
});

export async function enrichOne(w: string, read: typeof extract = extract) {
  const lease = id();
  const job = await tx(async (db) => {
    const s = scope(w, db);
    const e = await s.first(
      "SELECT * FROM enquiries WHERE w=? AND status='open' AND permissionStatus IN ('reply_only','marketing_allowed') AND (researchStatus='queued' OR (researchStatus='running' AND researchUntil<UTC_TIMESTAMP())) ORDER BY created LIMIT 1 FOR UPDATE SKIP LOCKED",
    );
    if (!e) return;
    if (e.researchTries >= 3) {
      await s.update("enquiries", e.id, {
        researchStatus: "failed",
        researchLease: null,
      });
      return;
    }
    await s.update("enquiries", e.id, {
      researchStatus: "running",
      researchLease: lease,
      researchUntil: new Date(Date.now() + 600000),
      researchTries: e.researchTries + 1,
    });
    return e;
  });
  if (!job) return;
  let result: Row,
    status = "complete";
  try {
    const host = String(job.researchHost || "").toLowerCase();
    check(
      z.hostname().safeParse(host).success &&
        host.includes(".") &&
        !/^(gmail|hotmail|outlook|icloud|yahoo|protonmail)\.com$/.test(
          host.replace(/^www\./, ""),
        ),
      "Add the company website to research this enquiry.",
      422,
    );
    const url = "https://" + host + "/";
    if (!demo) allowed(url);
    const domain = host.replace(/^www\./, "");
    const matches =
      demo && read === extract
        ? [{ ...fixture("Westport Demo", 88), domain }]
        : await read(
            w,
            url,
            "Identify the company that operates " +
              domain +
              ". Find only public business details. Omit individual contacts.",
          );
    const lead = matches.find((m) => m.domain === domain);
    check(
      lead && lead.facts.length,
      "No matching company facts. Verify the website.",
      422,
    );
    result = {
      name: lead.name,
      domain,
      url,
      facts: lead.facts,
      observedAt: new Date().toISOString(),
      demo,
    };
  } catch (error) {
    const problem = error instanceof Problem ? error : null;
    status =
      problem && problem.status < 500
        ? "needs_review"
        : job.researchTries < 2
          ? "queued"
          : "failed";
    result = {
      message:
        problem?.message ||
        "Could not read the approved source. Check the website and retry.",
    };
  }
  await tx(async (db) => {
    const s = scope(w, db),
      e = await s.get("enquiries", job.id, true);
    if (
      e.researchLease !== lease ||
      e.status !== "open" ||
      !["reply_only", "marketing_allowed"].includes(e.permissionStatus)
    )
      return;
    await s.update("enquiries", job.id, {
      researchStatus: status,
      researchData: JSON.stringify(result),
      researchLease: null,
      researchUntil: null,
    });
    await s.add("enquiry_history", {
      enquiryId: job.id,
      eventType: "research_" + status,
      detail: result.message || "Company research saved with source evidence.",
      actorId: null,
    });
    await s.audit("research." + status, job.id);
  });
}
