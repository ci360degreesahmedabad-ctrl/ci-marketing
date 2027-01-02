import { z } from "zod";
import { rule, clock, day, name as nameSchema, qualify } from "../../packages/shared/index";
import { allowed, extract, fixture, live, type Lead } from "./ai";
import { editor, owner, workspaceLock } from "./auth";
import { crm, saveDeal, version, write } from "./crm";
import {
  check,
  demo,
  id,
  normalize,
  Problem,
  scope,
  tx,
  type Row,
  type Scope,
} from "./db";
import { runIndexedDiscovery, type IndexedTransport } from "./google-leads";
crm.get("/search-rules", async (req, res) => {
  const s = scope(req.user.w);
  res.json({
    ...(await s.first("SELECT * FROM rules WHERE w=?")),
    sources: (await s.list("SELECT url FROM sources WHERE w=?")).map(
      (x) => x.url,
    ),
  });
});
write("/search-rules", async (s, u, b) => {
  owner(u);
  const { sources, ...fields } = rule.parse(b);
  if (!demo) sources.forEach(allowed);
  const old = await s.first("SELECT * FROM rules WHERE w=?");
  if (old) {
    await s.update("rules", old.id, fields, version.parse(b.version));
    await s.exec("DELETE FROM sources WHERE w=?");
  }
  const ruleId = old?.id || (await s.add("rules", fields));
  for (const url of new Set(sources)) await s.add("sources", { ruleId, url });
});
export async function promote(s: Scope, key: string, v: number, manual = true) {
  const c = await s.get("candidates", key, true);
  check(
    c.status === "review" && c.version === v,
    "Already reviewed or changed",
    409,
  );
  const duplicate = await s.first(
    "SELECT name,archived FROM companies WHERE w=? AND (normalized=? OR domain=?)",
    [c.normalized, c.domain],
  );
  check(
    !duplicate,
    duplicate?.archived
      ? duplicate.name +
          " is archived. Restore it from Companies, filter Archived, instead."
      : "Possible duplicate. Resolve the matching company first.",
    409,
  );
  const { id } = await saveDeal(s, {
    name: c.name,
    domain: c.domain,
    stage: "Suspect",
    amount: "0",
    currency: "USD",
    title: "Review company",
    notes: c.reason,
  });
  for (const table of ["facts", "contacts", "evidence", "candidate_sources"])
    await s.db.execute(
      "UPDATE " + table + " SET companyId=? WHERE w=? AND candidateId=?",
      [id, s.w, key],
    );
  await s.update("candidates", key, { status: "imported", companyId: id }, v);
  await s.exec(
    "UPDATE runs SET imported=imported+1,approved=approved+" +
      (manual ? "1" : "0") +
      " WHERE w=? AND id=?",
    [c.runId],
  );
  return { id };
}
write("/leads/:id/promote", async (s, u, b, k) => {
  owner(u);
  return promote(s, k, version.parse(b.version));
});
write("/leads/:id/dismiss", async (s, u, b, k) => {
  owner(u);
  check(
    (await s.get("candidates", k)).status === "review",
    "Already reviewed",
    409,
  );
  await s.update(
    "candidates",
    k,
    { status: "dismissed" },
    version.parse(b.version),
  );
});
write(
  "/facts/:id",
  async (s, u, b, k) => {
    editor(u);
    const parsed = z
      .object({
        detail: nameSchema,
        confidence: z.coerce.number().int().min(0).max(100).optional(),
        version: version,
      })
      .parse(b);
    await s.update(
      "facts",
      k,
      {
        detail: parsed.detail,
        ...(parsed.confidence !== undefined
          ? { confidence: parsed.confidence }
          : {}),
        manualOverride: 1,
      },
      parsed.version,
    );
    await s.audit("facts.manual_override", k, u.id);
  },
  "patch",
);
crm.get("/leads/:id/sources", async (req, res) => {
  const key = z.uuid().parse(req.params.id);
  const s = scope(req.user.w);
  res.json(
    await s.list(
      "SELECT id,candidateId,companyId,url,observedAt,runId,created FROM candidate_sources WHERE w=? AND (candidateId=? OR companyId=?) ORDER BY observedAt ASC",
      [key, key],
    ),
  );
});
export async function ingest(
  s: Scope,
  runId: string,
  r: Row,
  lead: Lead,
  url: string,
  observedAt = new Date(),
) {
  const { name, domain, reason, score } = lead,
    normalized = normalize(name);
  const existingCand = await s.first(
    "SELECT id FROM candidates WHERE w=? AND domain=?",
    [domain],
  );
  const existingCompany = await s.first(
    "SELECT id FROM companies WHERE w=? AND domain=?",
    [domain],
  );
  if (existingCand || existingCompany) {
    await s.exec("UPDATE runs SET duplicates=duplicates+1 WHERE w=? AND id=?", [
      runId,
    ]);
    await s.add("candidate_sources", {
      candidateId: existingCand?.id || null,
      companyId: existingCompany?.id || null,
      url,
      observedAt,
      runId,
    });
    // Enrich only missing fields; NEVER overwrite manual corrections
    if (existingCompany) {
      for (const { excerpt, ...fields } of lead.facts) {
        const existingFact = await s.first(
          "SELECT id,manualOverride FROM facts WHERE w=? AND companyId=? AND field=? LIMIT 1",
          [existingCompany.id, fields.field],
        );
        if (!existingFact) {
          const evidenceId = await s.add("evidence", {
            url,
            excerpt,
            observed: day("UTC", observedAt),
            observedAt,
            companyId: existingCompany.id,
          });
          await s.add("facts", {
            ...fields,
            evidenceId,
            companyId: existingCompany.id,
            manualOverride: 0,
          });
        }
      }
      await s.audit("lead.deduplicated_company", existingCompany.id, null);
    } else if (existingCand) {
      await s.audit("lead.deduplicated_candidate", existingCand.id, null);
    }
    return;
  }
  const competingCompany = await s.first(
    "SELECT id FROM companies WHERE w=? AND normalized=?",
    [normalized],
  );
  const competingCand = await s.first(
    "SELECT id FROM candidates WHERE w=? AND normalized=?",
    [normalized],
  );
  const ambiguous = competingCompany || competingCand;
  const candidateId = await s.add("candidates", {
    name,
    domain,
    score,
    normalized,
    runId,
    sourceUrl: url,
    observedAt,
    identityConflict: ambiguous ? 1 : 0,
    competingCompanyId: competingCompany?.id || null,
    reviewRequired: ambiguous ? 1 : 0,
    reason: (ambiguous ? "Competing identity match. " : "") + reason,
  });
  await s.add("candidate_sources", {
    candidateId,
    companyId: null,
    url,
    observedAt,
    runId,
  });
  for (const [table, items] of [
    ["facts", lead.facts],
    ["contacts", lead.contacts],
  ] as const) {
    for (const { excerpt, ...fields } of items) {
      const evidenceId = await s.add("evidence", {
        url,
        excerpt,
        observed: day("UTC", observedAt),
        observedAt,
        candidateId,
      });
      await s.add(table, { ...fields, evidenceId, candidateId });
    }
  }
  await s.exec("UPDATE runs SET found=found+1 WHERE w=? AND id=?", [runId]);
  if (!ambiguous && qualify(r.autoAdd, score, r.threshold)) {
    await promote(s, candidateId, 1, false);
    await s.audit("lead.autoAdd", candidateId);
  }
  return candidateId;
}
export async function tick(w: string, at = new Date()) {
  return tx(async (db) => {
    await workspaceLock(db, w);
    const s = scope(w, db),
      r = await s.first(
        "SELECT * FROM rules WHERE w=? AND enabled=1 FOR UPDATE",
      );
    if (!r || clock(r.zone, at) < r.startAt) return { queued: false };
    const localDay = day(r.zone, at);
    if (
      await s.first(
        "SELECT id FROM runs WHERE w=? AND ruleId=? AND localDay=?",
        [r.id, localDay],
      )
    )
      return { queued: false };
    const runId = await s.add("runs", { localDay, ruleId: r.id });
    await s.add("jobs", { runId });
    return { queued: true, runId };
  });
}
type Read = (w: string, url: string, brief: string) => Promise<Lead[]>;
const sample: Read = async () => [fixture("Harbor Freight Demo", 84)];
export async function work(
  w: string,
  read: Read = demo ? sample : extract,
  indexedTransport?: IndexedTransport,
) {
  await scope(w).exec("UPDATE runs SET status='failed',error='n8n callback expired' WHERE w=? AND status='waiting' AND created<DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 MINUTE)");
  const leaseId = id();
  let exhausted = false;
  const job = await tx(async (db) => {
    const s = scope(w, db);
    const j = await s.first(
      "SELECT * FROM jobs WHERE w=? AND (status='queued' OR (status='running' AND leaseUntil<UTC_TIMESTAMP())) ORDER BY created LIMIT 1 FOR UPDATE SKIP LOCKED",
    );
    if (!j) return;
    if (j.tries >= 3) {
      await s.update("jobs", j.id, { status: "failed", results: null });
      await s.update("runs", j.runId, {
        status: "failed",
        error: "Retry limit reached",
      });
      return;
    }
    await s.update("jobs", j.id, {
      tries: j.tries + 1,
      status: "running",
      leaseId,
      leaseUntil: new Date(Date.now() + 900000),
    });
    await s.update("runs", j.runId, { status: "running" });
    return j;
  });
  if (!job) return;
  try {
    const s = scope(w),
      run = await s.get("runs", job.runId),
      manual = run.discovery,
      r = manual ? {brief:manual.brief,enabled:true,autoAdd:false,version:1} : await s.get("rules", run.ruleId);
    check(r.enabled && (demo || live()), "Search paused or unavailable", 403);
    if (manual?.google) {
      exhausted = true;
      throw new Problem(
        410,
        "Legacy google_search discovery job retired. Start a new run with an approved Google Cloud index connection or direct URLs.",
      );
    }
    if (manual?.source?.kind === "google_cloud_index") {
      await runIndexedDiscovery(w, run.id, manual, ingest, indexedTransport);
      await tx(async (db) => {
        const t = scope(w, db);
        check(
          (await t.get("jobs", job.id, true)).leaseId === leaseId,
          "Lease expired",
          409,
        );
        await t.update("jobs", job.id, {
          status: "complete",
          leaseId: null,
          leaseUntil: null,
          results: null,
        });
      });
      return;
    }
    const urls: string[] =
      manual?.source?.kind === "direct_urls"
        ? manual.source.urls
        : manual?.urls || [];
    const sources = manual ? urls.map(url=>({url})) : await s.list(
      "SELECT url FROM sources WHERE w=? AND ruleId=?",
      [r.id],
    );
    // Reuse sources finished by an earlier try unless the search changed since.
    const done: Record<string, Lead[]> =
      job.results?.rule === r.version ? job.results.sources : {};
    let failed = 0,
      reason = "",
      last = job.tries >= 2;
    for (const { url } of sources) {
      if (done[url]) continue;
      try {
        done[url] = manual && demo && read===sample
          ? [fixture("Westport Packaging Demo",88),fixture("Oakline Ceramics Demo",81)]
          : await read(w, url, r.brief);
      } catch (e) {
        failed++;
        if (e instanceof Problem) reason = e.message;
        // The daily limit will not lift in time for another try.
        if (e instanceof Problem && e.status === 429) last = true;
        continue;
      }
      await tx(async (db) => {
        const t = scope(w, db);
        check(
          (await t.get("jobs", job.id, true)).leaseId === leaseId,
          "Lease expired",
          409,
        );
        await t.update("jobs", job.id, {
          leaseUntil: new Date(Date.now() + 900000),
          results: JSON.stringify({ rule: r.version, sources: done }),
        });
      });
    }
    const note =
      failed +
      " of " +
      sources.length +
      " sources failed. " +
      (reason || "Check source permissions and availability.");
    if (failed === sources.length) exhausted = last;
    check(!failed || (last && failed < sources.length), note, 502);
    await tx(async (db) => {
      await workspaceLock(db, w);
      const t = scope(w, db);
      check(
        (await t.get("jobs", job.id, true)).leaseId === leaseId,
        "Lease expired",
        409,
      );
      if(!manual) check(
        (await t.get("rules", r.id)).version === r.version,
        "Search changed",
        409,
      );
      for (const [url, leads] of Object.entries(done))
        for (const lead of leads) await ingest(t, run.id, r, lead, url);
      await t.update("runs", run.id, {
        status: "complete",
        pages: sources.length - failed,
        error: failed ? note : null,
      });
      await t.update("jobs", job.id, {
        status: "complete",
        leaseId: null,
        leaseUntil: null,
        results: null,
      });
    });
  } catch (e) {
    await tx(async (db) => {
      const t = scope(w, db);
      if ((await t.get("jobs", job.id, true)).leaseId !== leaseId) return;
      const status = job.tries >= 2 || exhausted ? "failed" : "queued";
      await t.update("jobs", job.id, {
        status,
        leaseId: null,
        // Results can hold contact details, so keep them only for a retry.
        ...(status === "failed" ? { results: null } : {}),
      });
      await t.update("runs", job.runId, {
        status,
        error:
          e instanceof Problem
            ? e.message.slice(0, 200)
            : "Check source permissions, AI settings or returned evidence.",
      });
    });
  }
}
