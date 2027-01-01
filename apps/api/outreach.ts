import { Router } from "express";
import { z } from "zod";
import {
  appointmentSchema,
  clock,
  name,
  next,
  rescheduleSchema,
  sequence,
} from "../../packages/shared/index";
import { claude, live } from "./ai";
import { editor, owner, workspaceLock } from "./auth";
import { crm, version, write } from "./crm";
import {
  check,
  demo,
  hash,
  Problem,
  scope,
  tx,
  type Row,
  type Scope,
} from "./db";
import { tick } from "./leads";
import { activeSkillsForScope } from "./sellbird";

const request = z.object({
  contactId: z.uuid(),
  offer: name,
  tone: name,
  sender: name,
  cta: name,
});
const pair = z.object({ email: sequence, linkedin: sequence });
export function example(
  full: string,
  company: string,
  b: z.infer<typeof request>,
) {
  const first = full.split(" ")[0];
  const email = ["Introduction", "Following up", "Closing the loop"].map(
    (subject, i) => ({
      subject: subject + " · " + company,
      body:
        [
          "Hi " +
            first +
            ",\n\nI wanted to introduce " +
            b.offer +
            " for " +
            company +
            ".",
          "Hi " +
            first +
            ",\n\nWould it help to share a short overview of " +
            b.offer +
            "?",
          "Hi " +
            first +
            ",\n\nI will close the loop here. Feel free to reach out if " +
            b.offer +
            " becomes relevant.",
        ][i] +
        (i === 2 ? "" : "\n\n" + b.cta) +
        "\n\n" +
        b.sender +
        "\nReply stop to opt out.",
    }),
  );
  const linkedin = email.map((_, i) => ({
    subject: "",
    body:
      [
        "Hi " +
          first +
          ", could we connect about " +
          b.offer +
          " at " +
          company +
          "?",
        "Hi " + first + ", " + b.cta,
        "Thanks for your time, " + first + ". I’ll leave it here.",
      ][i] + " Reply stop to opt out.",
  }));
  return { email, linkedin };
}
export async function createPair(
  s: Scope,
  c: Row,
  sender: string,
  data: z.infer<typeof pair>,
) {
  const ids = [];
  for (const channel of ["email", "linkedin"] as const) {
    const campaignId = await s.add("campaigns", {
      contactId: c.id,
      channel,
      sender,
      recipient: c[channel] || "",
    });
    ids.push(campaignId);
    for (const [position, step] of data[channel].entries())
      await s.add("steps", { ...step, campaignId, position });
    await s.add("draft_versions", {
      campaignId,
      versionNo: 1,
      stepsJson: JSON.stringify(data[channel]),
      editorId: null,
    });
  }
  return ids;
}
crm.post("/campaigns/whatsapp", async (req, res) => {
  owner(req.user);
  const b = request.parse(req.body),
    s = scope(req.user.w);
  const c = await s.get("contacts", b.contactId);
  check(
    c.companyId && c.verified && c.phone,
    "Verify this CRM contact with a phone number before WhatsApp drafting",
    409,
  );
  const co = await s.get("companies", c.companyId);
  check(!co.archived, "Archived company", 409);
  const first = c.name.split(" ")[0];
  const steps = sequence.parse([
    {
      subject: "",
      body: `Hi ${first}, ${b.sender} here regarding ${b.offer} for ${co.name}. ${b.cta} Reply stop to opt out.`,
    },
    {
      subject: "",
      body: `Quick follow-up ${first} on ${b.offer} for ${co.name}. ${b.cta} Reply stop to opt out.`,
    },
    {
      subject: "",
      body: `Closing the loop ${first} — let us know if ${b.offer} is useful later. Reply stop to opt out.`,
    },
  ]);
  const campaignId = await tx(async (db) => {
    await workspaceLock(db, s.w);
    const t = scope(s.w, db);
    owner(await t.get("members", req.user.id));
    await clear(t, c);
    const cid = await t.add("campaigns", {
      contactId: c.id,
      channel: "whatsapp",
      recipient: c.phone,
      sender: b.sender,
    });
    for (const [position, step] of steps.entries())
      await t.add("steps", { ...step, campaignId: cid, position });
    await t.add("draft_versions", {
      campaignId: cid,
      versionNo: 1,
      stepsJson: JSON.stringify(steps),
      editorId: req.user.id,
    });
    await t.audit("campaign.whatsapp", cid, req.user.id);
    return cid;
  });
  res.json({ id: campaignId });
});
crm.get("/campaigns/:id/versions", async (req, res) => {
  const key = z.uuid().parse(req.params.id);
  const s = scope(req.user.w);
  await s.get("campaigns", key);
  const [drafts, approvals] = await Promise.all([
    s.list(
      "SELECT id,campaignId,versionNo,editorId,created FROM draft_versions WHERE w=? AND campaignId=? ORDER BY versionNo ASC, created ASC",
      [key],
    ),
    s.list(
      "SELECT id,campaignId,contentVersion,memberId,created FROM approvals WHERE w=? AND campaignId=? ORDER BY created ASC",
      [key],
    ),
  ]);
  res.json({ drafts, approvals });
});
crm.post("/campaigns/generate", async (req, res) => {
  owner(req.user);
  const b = request.parse(req.body),
    s = scope(req.user.w);
  const c = await s.get("contacts", b.contactId);
  check(
    c.companyId && c.verified,
    "Verify this CRM contact before drafting",
    409,
  );
  const co = await s.get("companies", c.companyId);
  check(!co.archived, "Archived company", 409);
  const writerSkills = demo ? [] : await activeSkillsForScope(s, "writer");
  const data = pair.parse(
    demo
      ? example(c.name, co.name, b)
      : await claude(
          s.w,
          "Write separate email and LinkedIn messages for this business role using offer, tone, sender, CTA and the workspace sales playbooks. Return {email:[{subject,body}],linkedin:[{subject,body}]}. Each array contains exactly three items: introduction, useful follow up and closing note. Include Reply stop to opt out every time. No sensitive data or invented relationships.",
          {
            ...b,
            name: c.name,
            role: c.role,
            company: co.name,
            playbooks: writerSkills.map((sk) => ({
              title: sk.title,
              guidance: String(sk.body).slice(0, 1500),
            })),
          },
        ),
  );
  const ids = await tx(async (db) => {
    await workspaceLock(db, s.w);
    const t = scope(s.w, db);
    owner(await t.get("members", req.user.id));
    check(
      (await t.get("contacts", c.id)).version === c.version,
      "Contact changed",
      409,
    );
    const ids = await createPair(t, c, b.sender, data);
    await t.audit("campaign.generate", c.id, req.user.id);
    return ids;
  });
  res.json({ ids });
});
function identities(c: Row) {
  return [c.email, c.linkedin, c.phone].filter(Boolean).map((v) =>
    hash(
      String(v)
        .trim()
        .toLowerCase()
        .replace(/[?#].*|\/$/g, ""),
    ),
  );
}
function contactRecipient(c: Row, channel: string) {
  return channel === "whatsapp" ? c.phone : c[channel];
}
async function clear(s: Scope, c: Row) {
  const ids = identities(c);
  for (const digest of ids)
    check(
      !(await s.first(
        "SELECT id FROM suppressions WHERE w=? AND identityHash=?",
        [digest],
      )),
      "Contact opted out",
      409,
    );
  check(
    !(await s.first(
      "SELECT id FROM events WHERE w=? AND contactId=? AND kind IN ('replied','opted out','bounced')",
      [c.id],
    )),
    "Contact stopped",
    409,
  );
}
function marketingDigest(value: string, channel: string) {
  const key = value.trim().toLowerCase();
  return hash(channel === "linkedin" ? key.replace(/[?#].*|\/$/g, "") : key);
}
async function requireConsent(s: Scope, c: Row, a: Row) {
  await clear(s, c);
  const decision = await s.first(
    "SELECT status,evidence FROM consent_history WHERE w=? AND subjectDigest=? AND channel=? AND purpose='marketing' ORDER BY decisionNo DESC LIMIT 1",
    [marketingDigest(a.recipient, a.channel), a.channel],
  );
  check(
    decision?.status === "granted" && decision.evidence,
    "Documented marketing consent required for this recipient and channel",
    409,
  );
}
write("/contacts/:id/marketing-consent", async (s, u, b, k) => {
  owner(u);
  const input = z
    .object({
      channel: z.enum(["email", "linkedin", "whatsapp"]),
      recipient: z.string().trim().min(1).max(512),
      status: z.enum(["granted", "withdrawn"]),
      evidenceRef: z.string().trim().min(6).max(180),
    })
    .parse(b);
  const contact = await s.get("contacts", k, true);
  check(
    contactRecipient(contact, input.channel) === input.recipient,
    "Recipient changed",
    409,
  );
  const digest = marketingDigest(input.recipient, input.channel);
  if (input.status === "granted") await clear(s, contact);
  await s.add("consent_history", {
    subjectDigest: digest,
    contactId: k,
    enquiryId: null,
    channel: input.channel,
    purpose: "marketing",
    status: input.status,
    source: "owner_attestation",
    evidence: JSON.stringify({
      reference: input.evidenceRef,
      recordedBy: u.id,
    }),
  });
  if (input.status === "withdrawn") {
    await s.exec(
      "UPDATE campaigns SET status='stopped',version=version+1,nextAt=NULL WHERE w=? AND channel=? AND recipient=? AND status IN ('manual','scheduled')",
      [input.channel, input.recipient],
    );
    await s.exec(
      "UPDATE intake_outbox o JOIN consent_history h ON h.w=o.w AND h.enquiryId=o.enquiryId SET o.status='cancelled',o.leaseUntil=NULL WHERE o.w=? AND h.subjectDigest=? AND h.channel=? AND o.promotional=1 AND o.status IN ('queued','processing')",
      [digest, input.channel],
    );
  }
});
function enabled(channel: string) {
  return (
    !demo &&
    process.env.DELIVERY_ENABLED === "true" &&
    !!process.env.DELIVERY_URL?.startsWith("https://") &&
    !!process.env.DELIVERY_KEY &&
    (channel === "email"
      ? !!process.env.VERIFIED_SENDER
      : channel === "whatsapp"
        ? process.env.WHATSAPP_APPROVED === "true"
        : process.env.LINKEDIN_APPROVED === "true")
  );
}
const machineKeys = z.array(
  z.object({
    workspace: z.uuid().toLowerCase(),
    scope: z.enum(["search", "delivery", "events"]),
    digest: z
      .string()
      .regex(/^[a-f0-9]{64}$/i)
      .toLowerCase(),
  }),
);
function configuredKeys() {
  try {
    const keys = machineKeys.parse(
      JSON.parse(process.env.MACHINE_KEYS || "[]"),
    );
    // Reusing a token across tenants or actions makes its authority ambiguous.
    if (new Set(keys.map((k) => k.digest)).size === keys.length) return keys;
  } catch {
    // Invalid server configuration must never be echoed to callers.
  }
  return null;
}

function serviceUrl(raw: string | undefined) {
  if (!raw?.trim()) return "";
  try {
    const url = new URL(raw);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return "";
    return url.href.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

crm.get("/integrations", async (req, res) => {
  const keys = configuredKeys();
  const scopes = [
    ...new Set(
      (keys || [])
        .filter((k) => k.workspace === req.user.w.toLowerCase())
        .map((k) => k.scope),
    ),
  ];
  const url = serviceUrl(process.env.N8N_URL);
  const internal = serviceUrl(process.env.N8N_INTERNAL_URL || url);
  let healthy: boolean | null = null;
  if (url && internal) {
    try {
      const r = await fetch(internal + "/healthz/readiness", {
        signal: AbortSignal.timeout(1500),
        redirect: "error",
      });
      healthy = r.ok && (await r.json()).status === "ok";
    } catch {
      healthy = false;
    }
  }
  const perWorkspace = process.env.N8N_WORKSPACE_PATHS === "true";
  const shared = new Set(keys?.map((k) => k.workspace)).size > 1;
  const invalid =
    !keys ||
    (shared && !perWorkspace) ||
    Boolean(process.env.N8N_URL?.trim() && (!url || !internal));
  const showLinks = req.user.role === "owner" && url;
  res.json({
    demo,
    ai: live(),
    email: enabled("email"),
    linkedin: enabled("linkedin"),
    whatsapp: enabled("whatsapp"),
    n8n: {
      configured: Boolean(url || scopes.length),
      invalid,
      url: showLinks ? url : "",
      healthy,
      scopes,
      webhookUrl:
        showLinks && !invalid && scopes.includes("events")
          ? url +
            "/webhook/astra-events" +
            (perWorkspace ? "-" + req.user.w.toLowerCase() : "")
          : "",
    },
  });
});
crm.post("/integrations/n8n/trigger", async (req, res) => {
  owner(req.user);
  const target = z.enum(["search", "delivery"]).parse(req.body?.scope);
  const out =
    target === "search" ? await tick(req.user.w) : await dispatch(req.user.w);
  await scope(req.user.w).audit(
    "n8n.trigger." + target,
    req.user.w,
    req.user.id,
  );
  res.json({ ok: true, scope: target, result: out });
});
write("/campaigns/:id/edit", async (s, u, b, k) => {
  owner(u);
  const a = await s.get("campaigns", k, true);
  check(
    ["scheduled", "draft", "manual"].includes(a.status) && a.sent === 0,
    "Sequence already started",
    409,
  );
  const steps = sequence.parse(b.steps);
  for (const [i, step] of steps.entries())
    await s.db.execute(
      "UPDATE steps SET subject=?,body=? WHERE w=? AND campaignId=? AND position=?",
      [step.subject, step.body, s.w, k, i],
    );
  const ver = version.parse(b.version);
  await s.update("campaigns", k, { status: "draft", nextAt: null }, ver);
  await s.add("draft_versions", {
    campaignId: k,
    versionNo: ver + 1,
    stepsJson: JSON.stringify(steps),
    editorId: u.id,
  });
});
write("/campaigns/:id/approve", async (s, u, b, k) => {
  owner(u);
  const a = await s.get("campaigns", k, true),
    c = await s.get("contacts", a.contactId);
  check(
    a.status === "draft" &&
      c.verified &&
      a.recipient &&
      a.recipient === contactRecipient(c, a.channel),
    "Verified recipient required",
    409,
  );
  await requireConsent(s, c, a);
  if (enabled(a.channel) && a.channel === "email")
    check(
      a.sender === process.env.VERIFIED_SENDER,
      "Use the verified sender address",
      409,
    );
  await s.update(
    "campaigns",
    k,
    { status: enabled(a.channel) ? "scheduled" : "manual", nextAt: new Date() },
    version.parse(b.version),
  );
  await s.add("approvals", {
    campaignId: k,
    recipient: a.recipient,
    memberId: u.id,
    contentVersion: a.version + 1,
  });
});
write("/campaigns/:id/stop", async (s, u, b, k) => {
  owner(u);
  const a = await s.get("campaigns", k, true);
  check(
    ["draft", "manual", "scheduled", "sending"].includes(a.status),
    "Already stopped",
    409,
  );
  await s.update(
    "campaigns",
    k,
    { status: "stopped", nextAt: null },
    version.parse(b.version),
  );
});
async function validate(s: Scope, a: Row) {
  const c = await s.get("contacts", a.contactId);
  check(
    c.verified &&
      contactRecipient(c, a.channel) === a.recipient &&
      !(await s.get("companies", c.companyId)).archived,
    "Invalid recipient",
    409,
  );
  await requireConsent(s, c, a);
  const approval = await s.first(
    "SELECT * FROM approvals WHERE w=? AND campaignId=? AND contentVersion=? AND recipient=?",
    [a.id, a.version, a.recipient],
  );
  check(approval, "Approval expired", 409);
  return approval;
}
async function confirmed(s: Scope, a: Row, receipt: string, at: Date) {
  const sent = a.sent + 1;
  await s.db.execute(
    "UPDATE attempts SET state='sent',receipt=? WHERE w=? AND campaignId=? AND stepNo=?",
    [receipt, s.w, a.id, a.sent],
  );
  await s.db.execute(
    "UPDATE campaigns SET sent=?,nextAt=?,status=? WHERE w=? AND id=? AND status IN ('manual','sending','uncertain')",
    [
      sent,
      next(sent, at),
      sent >= 3 ? "sent" : a.status === "manual" ? "manual" : "scheduled",
      s.w,
      a.id,
    ],
  );
}
write("/campaigns/:id/preflight", async (s, u, _b, k) => {
  owner(u);
  const a = await s.get("campaigns", k, true);
  check(
    !demo && a.status === "manual" && a.nextAt <= new Date(),
    "Manual step is unavailable",
    409,
  );
  await validate(s, a);
});
write("/campaigns/:id/confirm", async (s, u, b, k) => {
  owner(u);
  check(!demo, "Delivery confirmation is disabled for demo data", 403);
  const a = await s.get("campaigns", k, true);
  check(
    a.status === "manual" &&
      a.sent === b.sent &&
      a.nextAt <= new Date() &&
      b.confirmed === true,
    "Not due or already recorded",
    409,
  );
  const approval = await validate(s, a);
  await s.add("attempts", {
    campaignId: k,
    stepNo: a.sent,
    state: "manual",
    approvalId: approval.id,
  });
  await confirmed(s, a, "manual confirmation", new Date());
});
export const event = z.object({
  eventKey: name,
  contactId: z.uuid(),
  kind: z.enum(["replied", "opted out", "bounced", "delivered", "failed"]),
  attemptId: z.uuid().optional(),
  receipt: name.optional(),
});
export async function receive(w: string, b: z.infer<typeof event>) {
  return tx(async (db) => {
    await workspaceLock(db, w);
    const s = scope(w, db);
    if (
      await s.first("SELECT id FROM events WHERE w=? AND eventKey=?", [
        b.eventKey,
      ])
    )
      return { duplicate: true };
    const c = await s.get("contacts", b.contactId);
    await s.add("events", {
      contactId: c.id,
      kind: b.kind,
      eventKey: b.eventKey,
    });
    if (b.kind === "delivered" || b.kind === "failed") {
      const attempt = await s.get("attempts", z.uuid().parse(b.attemptId));
      const a = await s.get("campaigns", attempt.campaignId, true);
      check(c.id === a.contactId, "Contact mismatch", 409);
      if (
        attempt.stepNo !== a.sent ||
        !["uncertain", "sending"].includes(a.status)
      )
        return { ignored: true };
      if (b.kind === "delivered")
        await confirmed(s, a, name.parse(b.receipt), new Date());
      else {
        await s.update("attempts", attempt.id, { state: "failed" });
        await s.update("campaigns", a.id, { status: "failed", nextAt: null });
      }
    } else {
      if (b.kind !== "replied")
        for (const identityHash of identities(c))
          await s.exec(
            "INSERT IGNORE INTO suppressions(w,id,identityHash) VALUES(?,UUID(),?)",
            [identityHash],
          );
      await db.execute(
        "UPDATE campaigns SET status=?,nextAt=NULL WHERE w=? AND contactId=?",
        [b.kind === "bounced" ? "failed" : b.kind, w, c.id],
      );
    }
    await s.audit("event." + b.kind, c.id);
    return { accepted: true };
  });
}
write("/contacts/:id/event", async (s, u, b, k) => {
  owner(u);
  const c = await s.get("contacts", k);
  const kind = z.enum(["replied", "opted out"]).parse(b.kind);
  await s.add("events", { contactId: k, eventKey: crypto.randomUUID(), kind });
  if (kind === "opted out")
    for (const digest of identities(c))
      await s.exec(
        "INSERT IGNORE INTO suppressions(w,id,identityHash) VALUES(?,UUID(),?)",
        [digest],
      );
  await s.db.execute(
    "UPDATE campaigns SET status=?,nextAt=NULL WHERE w=? AND contactId=?",
    [kind, u.w, k],
  );
});
type Delivery = (
  payload: Row,
) => Promise<{ state: "sent" | "failed" | "uncertain"; receipt?: string }>;
const deliver: Delivery = async (payload) => {
  const res = await fetch(process.env.DELIVERY_URL!, {
    method: "POST",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + process.env.DELIVERY_KEY,
      "Idempotency-Key": payload.attemptId,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) return { state: "uncertain" };
  return z
    .object({
      state: z.enum(["sent", "failed", "uncertain"]),
      receipt: name.optional(),
    })
    .parse(await res.json());
};
export async function reconcilePendingSends(w: string) {
  return tx(async (db) => {
    await workspaceLock(db, w);
    const s = scope(w, db);
    const held = await s.exec(
      "UPDATE campaigns SET status='uncertain',nextAt=NULL,version=version+1 WHERE w=? AND status='sending'",
    );
    await s.exec(
      "UPDATE attempts SET state='uncertain' WHERE w=? AND state='sending'",
    );
    await s.audit("ops.reconcile_pending", w, null);
    return { heldForReconciliation: held };
  });
}
export async function dispatch(
  w: string,
  at = new Date(),
  adapter: Delivery = deliver,
) {
  const testing = process.env.NODE_ENV === "test" && adapter !== deliver;
  const payload = await tx(async (db) => {
    const space = await workspaceLock(db, w),
      s = scope(w, db);
    await s.exec(
      "UPDATE campaigns SET status='uncertain' WHERE w=? AND status='sending' AND id IN (SELECT campaignId FROM attempts WHERE w=? AND state='sending' AND created<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 15 MINUTE))",
      [w],
    );
    if (!testing && (demo || space.demo)) return;
    const time = clock(space.zone, at);
    if (time < "09:00" || time >= "18:00") return;
    if (
      (
        await s.first(
          "SELECT COUNT(*) n FROM attempts WHERE w=? AND created>DATE_SUB(UTC_TIMESTAMP(),INTERVAL 1 HOUR)",
        )
      ).n >= 20
    )
      return;
    const channels = ["email", "linkedin", "whatsapp"].filter(
      (c) => testing || enabled(c),
    );
    if (!channels.length) return;
    let a: Row | undefined, approval: Row | undefined;
    while (!approval) {
      // Skip channels and senders that cannot deliver, so they never hold up others.
      a = await s.first(
        "SELECT * FROM campaigns WHERE w=? AND status='scheduled' AND nextAt<=? AND channel IN (" +
          channels.map(() => "?").join(",") +
          ") AND (? OR channel<>'email' OR sender=?) ORDER BY nextAt,id LIMIT 1 FOR UPDATE",
        [at, ...channels, testing, process.env.VERIFIED_SENDER || ""],
      );
      if (!a) return;
      try {
        approval = await validate(s, a);
      } catch (e) {
        if (!(e instanceof Problem)) throw e;
        // Opted out, changed or archived since approval: stop it and move on.
        await s.exec(
          "UPDATE campaigns SET status='stopped',nextAt=NULL WHERE w=? AND id=?",
          [a.id],
        );
        await s.audit("campaign.autoStop", a.id);
      }
    }
    if (!a) return;
    const step = await s.first(
      "SELECT subject,body FROM steps WHERE w=? AND campaignId=? AND position=?",
      [a.id, a.sent],
    );
    const attemptId = await s.add("attempts", {
      campaignId: a.id,
      stepNo: a.sent,
      state: "sending",
      approvalId: approval.id,
    });
    await s.exec("UPDATE campaigns SET status='sending' WHERE w=? AND id=?", [
      a.id,
    ]);
    return {
      attemptId,
      campaignId: a.id,
      contactId: a.contactId,
      channel: a.channel,
      recipient: a.recipient,
      sender: a.sender,
      ...step,
    };
  });
  if (!payload) return { claimed: false };
  return tx(async (db) => {
    await workspaceLock(db, w);
    const s = scope(w, db),
      a = await s.get("campaigns", payload.campaignId, true);
    if (a.status !== "sending") {
      await s.update("attempts", payload.attemptId, { state: "cancelled" });
      return { claimed: false };
    }
    try {
      await validate(s, a);
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      await s.update("attempts", payload.attemptId, { state: "cancelled" });
      await s.update("campaigns", a.id, { status: "stopped", nextAt: null });
      await s.audit("campaign.autoStop", a.id);
      return { claimed: false };
    }
    const result = await adapter(payload).catch(() => ({
      state: "uncertain" as const,
      receipt: undefined,
    }));
    if (result.state === "sent" && result.receipt)
      await confirmed(s, a, result.receipt, testing ? at : new Date());
    else {
      const status = result.state === "failed" ? "failed" : "uncertain";
      await s.update("attempts", payload.attemptId, { state: status });
      await s.exec(
        "UPDATE campaigns SET status='" +
          status +
          "',nextAt=NULL WHERE w=? AND id=?",
        [a.id],
      );
    }
    return { claimed: true };
  });
}
export const machine = Router();
for (const [path, scopeName] of [
  ["/automation/tick", "search"],
  ["/outreach/tick", "delivery"],
  ["/outreach/event", "events"],
]) {
  machine.post(path, async (req, res) => {
    const token = req.get("Authorization")?.match(/^Bearer (.{32,256})$/)?.[1];
    const credentials = configuredKeys();
    check(credentials, "Machine authentication unavailable", 503);
    const digest = token && hash(token);
    const auth = credentials.find(
      (k) => k.scope === scopeName && k.digest === digest,
    );
    check(auth, "Invalid machine credentials", 401);
    const w = auth.workspace;
    res.json(
      scopeName === "search"
        ? await tick(w)
        : scopeName === "delivery"
          ? await dispatch(w)
          : await receive(w, event.parse(req.body)),
    );
  });
}
crm.get("/appointments", async (req, res) => {
  res.json(
    await scope(req.user.w).list(
      "SELECT a.*, p.name person, co.name companyName FROM appointments a JOIN contacts p ON p.w=a.w AND p.id=a.contactId LEFT JOIN companies co ON co.w=a.w AND co.id=a.companyId WHERE a.w=? ORDER BY a.scheduledAt ASC",
    ),
  );
});
write("/appointments", async (s, u, b) => {
  editor(u);
  const parsed = appointmentSchema.parse(b);
  const existing = await s.first(
    "SELECT id,status,scheduledAt FROM appointments WHERE w=? AND bookingId=?",
    [parsed.bookingId],
  );
  if (existing) {
    return {
      duplicate: true,
      id: existing.id,
      status: existing.status,
      scheduledAt: existing.scheduledAt,
    };
  }
  const c = await s.get("contacts", parsed.contactId);
  const apptId = await s.add("appointments", {
    bookingId: parsed.bookingId,
    contactId: c.id,
    companyId: c.companyId || null,
    title: parsed.title,
    scheduledAt: new Date(parsed.scheduledAt),
    zone: parsed.zone,
    status: "scheduled",
    rescheduleCount: 0,
  });
  await s.audit("appointments.create", apptId, u.id);
  return { duplicate: false, id: apptId };
});
write(
  "/appointments/:id/reschedule",
  async (s, u, b, k) => {
    editor(u);
    const parsed = rescheduleSchema.parse(b);
    const existing = await s.get("appointments", k, true);
    check(existing.status !== "cancelled", "Appointment cancelled", 409);
    await s.update(
      "appointments",
      k,
      {
        scheduledAt: new Date(parsed.scheduledAt),
        zone: parsed.zone || existing.zone,
        status: "rescheduled",
        rescheduleCount: Number(existing.rescheduleCount) + 1,
      },
      parsed.version,
    );
    await s.audit("appointments.reschedule", k, u.id);
  },
  "patch",
);
write("/appointments/:id/cancel", async (s, u, b, k) => {
  editor(u);
  await s.update(
    "appointments",
    k,
    { status: "cancelled" },
    version.parse(b.version),
  );
  await s.audit("appointments.cancel", k, u.id);
});
