import { Router } from "express";
import { z } from "zod";
import {
  actions,
  article,
  company,
  contact,
  health,
  name,
  price,
  task,
  zone,
  type Deal,
} from "../../packages/shared/index";
import {
  check,
  dealSql,
  demo,
  hash,
  normalize,
  scope,
  secret,
  tx,
  type Row,
  type Scope,
} from "./db";
import {
  code,
  editor,
  mailer,
  notify,
  owner,
  superAdmin,
  workspaceLock,
} from "./auth";
import { adaptersCrm } from "./adapters";
import { deliveryCrm } from "./delivery";
import { googleLeadsCrm } from "./google-leads";
import { intakeCrm } from "./intake";
import { reportsCrm } from "./reports";
import { sellbirdCrm } from "./sellbird";
export const crm = Router();
crm.use(intakeCrm);
crm.use(adaptersCrm);
crm.use(deliveryCrm);
crm.use(reportsCrm);
crm.use(sellbirdCrm);
crm.use(googleLeadsCrm);
export const version = z.number().int().positive();
type Write = (s: Scope, u: Row, b: Row, key: string) => Promise<unknown>;
export function write(
  path: string,
  fn: Write,
  method: "post" | "patch" | "delete" = "post",
) {
  crm[method](path, async (req, res) => {
    const u = req.user,
      key = String((req.params as Row).id || "");
    if (key) z.uuid().parse(key);
    const result = await tx(async (db) => {
      const s = scope(u.w, db);
      await workspaceLock(db, u.w);
      const member = await s.get("members", u.id);
      check(
        ["owner", "member", "editor"].includes(member.role),
        "Access revoked",
        403,
      );
      const result = await fn(
        s,
        { ...u, role: member.role },
        req.body || {},
        key,
      );
      await s.audit(
        method + " " + path,
        key || ((result as Row)?.id ?? null),
        u.id,
      );
      return result;
    });
    res.json(result ?? { ok: true });
  });
}
export async function saveDeal(s: Scope, b: Row, key?: string) {
  const { amount, currency, title, due, repId, domain, ...data } =
    company.parse(b);
  const computedAmount =
    (amount === "0" || amount === "0.00") &&
    data.monthlyFee !== null &&
    data.contractMonths !== null &&
    data.monthlyFee > 0 &&
    data.contractMonths > 0
      ? (data.monthlyFee * data.contractMonths).toFixed(2)
      : amount;
  const effectiveDue = due || data.firstContactOn || null;
  const effectiveTitle =
    title || (data.serviceToOffer ? `Offer: ${data.serviceToOffer}` : "");
  const fields = {
    ...data,
    firstContactOn: data.firstContactOn || null,
    repId: repId || null,
    domain: domain || null,
    normalized: normalize(data.name),
    status: data.stage === "Order" ? "won" : "active",
  };
  if (repId) await s.get("reps", repId);
  if (domain) {
    const match = await s.first(
      "SELECT name,archived FROM companies WHERE w=? AND domain=? AND id<>?",
      [domain, key || ""],
    );
    check(
      !match,
      match?.archived
        ? match.name +
            " is archived with this website. Restore it from Companies, filter Archived."
        : match?.name + " already uses this website.",
      409,
    );
  }
  if (key) {
    const old = await s.get("companies", key);
    check(old.status !== "declined", "Reopen before editing", 409);
    await s.update("companies", key, fields, version.parse(b.version));
    await s.db.execute(
      "UPDATE opportunities SET amount=?,currency=? WHERE w=? AND companyId=?",
      [computedAmount, currency, s.w, key],
    );
    await s.db.execute(
      "UPDATE tasks SET title=?,due=? WHERE w=? AND companyId=?",
      [effectiveTitle, effectiveDue, s.w, key],
    );
  } else {
    key = await s.add("companies", fields);
    await s.add("opportunities", {
      amount: computedAmount,
      currency,
      companyId: key,
    });
    await s.add("tasks", {
      title: effectiveTitle,
      due: effectiveDue,
      companyId: key,
    });
    if (data.decisionMaker) {
      await s.add("contacts", {
        companyId: key,
        name: data.decisionMaker,
        role: data.decisionMakerRole || "Decision maker",
        designation: data.decisionMakerRole || null,
        email: data.publishedEmail || null,
        phone: data.publishedPhone || null,
        verified: 0,
      });
    }
  }
  return { id: key };
}
crm.get("/dashboard", async (req, res) => {
  const s = scope(req.user.w);
  const deals = await s.list(
    dealSql + " AND c.archived=0 ORDER BY c.created DESC,c.id",
  );
  res.json(deals.map((c) => ({ ...c, ...health(c as Deal, req.user.zone) })));
});
crm.get("/companies", async (req, res) => {
  const s = scope(req.user.w);
  const cursor = z.uuid().optional().parse(req.query.cursor);
  const q = z.string().max(130).default("").parse(req.query.q);
  const archived = z.enum(["0", "1"]).default("0").parse(req.query.archived);
  const result = await s.list(
    dealSql +
      " AND c.archived=? AND c.id>? AND c.name LIKE ? ORDER BY c.id LIMIT 26",
    [Number(archived), cursor || "", "%" + q + "%"],
  );
  res.json({
    items: result.slice(0, 25),
    next: result.length > 25 ? result[24].id : null,
  });
});
write("/companies", async (s, u, b) => {
  editor(u);
  return saveDeal(s, b);
});
write(
  "/companies/:id",
  async (s, u, b, key) => {
    editor(u);
    return saveDeal(s, b, key);
  },
  "patch",
);
write("/companies/:id/archive", async (s, u, b, key) => {
  editor(u);
  await s.update("companies", key, { archived: 1 }, version.parse(b.version));
  await s.exec(
    "UPDATE campaigns SET status='stopped',nextAt=NULL WHERE w=? AND contactId IN (SELECT id FROM contacts WHERE w=? AND companyId=?) AND status IN ('scheduled','draft','manual')",
    [s.w, key],
  );
});
write("/companies/:id/restore", async (s, u, b, key) => {
  editor(u);
  check((await s.get("companies", key, true)).archived, "Not archived", 409);
  await s.update("companies", key, { archived: 0 }, version.parse(b.version));
});
write("/companies/:id/activity", async (s, u, b, key) => {
  const old = await s.first(
    dealSql + " AND c.id=? AND c.archived=0 FOR UPDATE",
    [key],
  );
  check(old);
  const v = version.parse(b.version);
  let { title, due } = task.parse(b);
  let state: Row;
  if (b.kind === "Undo") {
    const latest = await s.first(
      "SELECT * FROM activities WHERE w=? AND companyId=? AND undone=0 ORDER BY created DESC LIMIT 1 FOR UPDATE",
      [key],
    );
    check(
      latest?.snapshot && latest.snapshot.version + 1 === old.version,
      "Latest action cannot be undone",
      409,
    );
    const snap = latest.snapshot;
    state = {
      stage: snap.stage,
      status: snap.status,
      lastAt: snap.lastAt ? new Date(snap.lastAt) : null,
    };
    title = snap.title;
    due = snap.due;
    await s.update("activities", latest.id, { undone: 1 });
  } else {
    const kind = z.enum(actions).parse(b.kind);
    check(
      old.status === "active" || kind === "Reopen",
      "Reopen this company first",
      409,
    );
    const stage =
      (
        {
          Quotation: "Negotiation",
          Agreement: "Closure",
          Signature: "Order",
          Reopen: "Prospect",
        } as Row
      )[kind] || old.stage;
    const status =
      kind === "Decline" ? "declined" : stage === "Order" ? "won" : "active";
    state = { status, stage, lastAt: new Date() };
    if (status !== "active") {
      title = "";
      due = null;
    }
    const { lastAt, version, stage: previous, status: before } = old;
    await s.add("activities", {
      kind,
      companyId: key,
      actorId: u.id,
      note: z.string().max(4000).default("").parse(b.note),
      snapshot: JSON.stringify({
        lastAt,
        version,
        stage: previous,
        status: before,
        title: old.title,
        due: old.due,
      }),
    });
  }
  await s.update("companies", key, state, v);
  await s.db.execute(
    "UPDATE tasks SET title=?,due=? WHERE w=? AND companyId=?",
    [title, due || null, u.w, key],
  );
});
for (const [table, schema] of Object.entries({
  news: article,
  resources: article,
  reps: z.object({ name: name.max(100) }),
  prices: price.extend({ name: name.max(120) }),
})) {
  crm.get("/" + table, async (req, res) =>
    res.json(
      await scope(req.user.w).list(
        "SELECT * FROM " + table + " WHERE w=? ORDER BY created DESC",
      ),
    ),
  );
  write("/" + table, async (s, u, b) => {
    editor(u);
    return { id: await s.add(table, schema.parse(b)) };
  });
  write(
    "/" + table + "/:id",
    async (s, u, b, key) => {
      editor(u);
      await s.update(table, key, schema.parse(b), version.parse(b.version));
    },
    "patch",
  );
  write(
    "/" + table + "/:id",
    async (s, u, b, key) => {
      editor(u);
      check(
        await s.exec(
          "DELETE FROM " + table + " WHERE w=? AND id=? AND version=?",
          [key, version.parse(b.version)],
        ),
        "Record changed",
        409,
      );
    },
    "delete",
  );
}
// Tables that grow with use accept filters, so screens load one record's rows.
for (const [table, filters] of Object.entries({
  activities: ["companyId"],
  contacts: ["id", "companyId", "candidateId"],
  tasks: ["companyId"],
  facts: ["companyId", "candidateId"],
  evidence: ["companyId", "candidateId"],
  runs: [],
  candidates: [],
  steps: ["campaignId"],
  attempts: ["campaignId"],
})) {
  crm.get(
    "/" + (table === "candidates" ? "leads" : table),
    async (req, res) => {
      const used = filters.filter((f) => req.query[f] !== undefined);
      const data = await scope(req.user.w).list(
        "SELECT * FROM " +
          table +
          " WHERE w=?" +
          used.map((f) => " AND " + f + "=?").join("") +
          " ORDER BY created DESC",
        used.map((f) => z.uuid().parse(req.query[f])),
      );
      res.json(data.map((r) => ({ ...r, snapshot: undefined })));
    },
  );
}
crm.get("/campaigns", async (req, res) =>
  res.json(
    await scope(req.user.w).list(
      "SELECT c.*,p.name person,p.role personRole,p.companyId FROM campaigns c JOIN contacts p ON p.w=c.w AND p.id=c.contactId WHERE c.w=? ORDER BY c.created DESC",
    ),
  ),
);
write("/contacts", async (s, u, b) => {
  editor(u);
  const companyId = z.uuid().parse(b.companyId);
  await s.get("companies", companyId);
  return {
    id: await s.add("contacts", {
      companyId,
      ...contact.parse(b),
      verified: 1,
    }),
  };
});
write(
  "/contacts/:id",
  async (s, u, b, k) => {
    editor(u);
    const person = await s.get("contacts", k);
    if (!person.companyId) owner(u);
    check(
      !(await s.first(
        "SELECT id FROM campaigns WHERE w=? AND contactId=? AND status IN ('sending','uncertain')",
        [k],
      )),
      "Resolve open attempts first",
      409,
    );
    await s.update(
      "contacts",
      k,
      { ...contact.parse(b), verified: 1 },
      version.parse(b.version),
    );
    await s.exec(
      "UPDATE campaigns SET status='stopped',nextAt=NULL,version=version+1 WHERE w=? AND contactId=? AND status IN ('draft','scheduled','manual')",
      [k],
    );
  },
  "patch",
);
crm.get("/team", async (req, res) => {
  const s = scope(req.user.w);
  const members = await s.list(
    "SELECT m.id,m.role,u.email FROM members m JOIN users u ON u.id=m.userId WHERE m.w=? AND role!='revoked'",
  );
  const invites =
    req.user.role === "owner"
      ? await s.list(
          "SELECT id,email,role,expires FROM invites WHERE w=? AND used=0 AND expires>UTC_TIMESTAMP()",
        )
      : [];
  res.json({
    members: members.map((m) => ({ ...m, superAdmin: superAdmin(m.email) })),
    invites,
  });
});
write("/team/invite", async (s, u, b) => {
  owner(u);
  const role = z.enum(["editor", "member"]).parse(b.role),
    email = z.email().toLowerCase().parse(b.email),
    token = secret();
  await s.add("invites", {
    role,
    email,
    tokenHash: hash(token),
    expires: new Date(Date.now() + 172800000),
  });
  if (demo || !mailer()) return { token };
  await notify(email, "invite", token);
});
// For teammates who cannot receive a reset email.
write("/team/:id/reset", async (s, u, _b, k) => {
  check(superAdmin(u.email), "Super admin access required", 403);
  const member = await s.get("members", k);
  check(member.role !== "revoked" && !(k === u.id));
  return { reset: await code(member.userId, "reset", s.db) };
});
write("/team/:id/revoke", async (s, u, b, k) => {
  owner(u);
  if (b.invite === true) await s.update("invites", k, { used: 1 });
  else {
    const member = await s.get("members", k);
    check(member.role !== "owner", "Cannot revoke owner", 403);
    await s.update("members", k, { role: "revoked" });
    await s.exec("DELETE FROM sessions WHERE w=? AND memberId=?", [k]);
  }
});
write("/settings", async (s, u, b) => {
  owner(u);
  const days = z.coerce.number().int().min(1).max(3650).parse(b.retentionDays);
  await s.db.execute(
    "UPDATE workspaces SET retentionDays=?, zone=? WHERE id=?",
    [days, zone.parse(b.zone), u.w],
  );
  await s.exec(
    "DELETE FROM audit WHERE w=? AND created<DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? DAY)",
    [days],
  );
});
crm.get("/privacy", async (req, res) => {
  owner(req.user);
  const s = scope(req.user.w),
    out: Row = {};
  for (const t of [
    "companies",
    "contacts",
    "opportunities",
    "evidence",
    "facts",
    "activities",
    "tasks",
    "candidates",
    "campaigns",
    "steps",
    "audit",
    "suppressions",
    "enquiries",
    "intake_outbox",
    "intake_quarantine",
    "enquiry_history",
    "consent_history",
    "routing_rules",
    "enquiry_escalations",
    "connector_form_maps",
    "candidate_sources",
    "draft_versions",
    "appointments",
    "quotes",
    "projects",
    "project_kickoffs",
    "draft_invoices",
    "report_snapshots",
    "payment_receipts",
  ])
    out[t] = await s.list("SELECT * FROM " + t + " WHERE w=?");
  out.intake_bindings = await s.list(
    "SELECT id,connector,formId,label,defaultRepId,active,created,version FROM intake_bindings WHERE w=?",
  );
  out.connector_accounts = await s.list(
    "SELECT id,connector,label,status,healthMessage,lastCursor,lastSyncAt,lastErrorAt,created,version FROM connector_accounts WHERE w=?",
  );
  await s.audit("privacy.export", req.user.w, req.user.id);
  res.json(out);
});
crm.get("/ops/status", async (req, res) => {
  owner(req.user);
  const s = scope(req.user.w);
  const [
    pendingRow,
    uncertainRow,
    staleJobsRow,
    staleOutboxRow,
    pausedConnRow,
    quarantineRow,
  ] = await Promise.all([
    s.first("SELECT COUNT(*) n FROM campaigns WHERE w=? AND status='sending'"),
    s.first("SELECT COUNT(*) n FROM campaigns WHERE w=? AND status='uncertain'"),
    s.first(
      "SELECT COUNT(*) n FROM jobs WHERE w=? AND status='running' AND leaseUntil<UTC_TIMESTAMP()",
    ),
    s.first(
      "SELECT COUNT(*) n FROM intake_outbox WHERE w=? AND status='processing' AND leaseUntil<UTC_TIMESTAMP()",
    ),
    s.first(
      "SELECT COUNT(*) n FROM connector_accounts WHERE w=? AND status!='active'",
    ),
    s.first("SELECT COUNT(*) n FROM intake_quarantine WHERE w=?"),
  ]);
  res.json({
    ok: true,
    pendingSends: Number(pendingRow?.n || 0),
    uncertainSends: Number(uncertainRow?.n || 0),
    staleJobLeases: Number(staleJobsRow?.n || 0),
    staleOutboxLeases: Number(staleOutboxRow?.n || 0),
    pausedConnectors: Number(pausedConnRow?.n || 0),
    quarantinedEvents: Number(quarantineRow?.n || 0),
    retentionDays: req.user.retentionDays,
  });
});
crm.post("/ops/reconcile-pending", async (req, res) => {
  owner(req.user);
  const { reconcilePendingSends } = await import("./outreach");
  res.json(await reconcilePendingSends(req.user.w));
});
write("/contacts/:id/erase", async (s, u, _b, k) => {
  owner(u);
  const c = await s.get("contacts", k, true);
  check(
    !(await s.first(
      "SELECT id FROM campaigns WHERE w=? AND contactId=? AND status='sending'",
      [k],
    )),
    "Resolve pending sends",
    409,
  );
  await s.exec(
    "UPDATE steps SET body='[erased]',subject=NULL WHERE w=? AND campaignId IN (SELECT id FROM campaigns WHERE w=? AND contactId=?)",
    [u.w, k],
  );
  await s.exec(
    "UPDATE approvals SET recipient='[erased]' WHERE w=? AND campaignId IN (SELECT id FROM campaigns WHERE w=? AND contactId=?)",
    [u.w, k],
  );
  await s.exec(
    "UPDATE campaigns SET recipient='[erased]',status='stopped',nextAt=NULL WHERE w=? AND contactId=?",
    [k],
  );
  await s.exec(
    "UPDATE enquiries SET contactName='[erased]',contactEmail='',contactPhone='',researchHost=NULL,researchStatus='cancelled',researchData=NULL,researchLease=NULL WHERE w=? AND contactId=?",
    [k],
  );
  if (c.evidenceId)
    await s.update("evidence", c.evidenceId, { excerpt: "[erased]", url: "" });
  await s.update("contacts", k, {
    name: "[erased]",
    role: "",
    email: null,
    phone: null,
    linkedin: null,
    designation: null,
    verified: 0,
  });
});
