import { createHmac, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import {
  salesSkillCreateSchema,
  salesSkillUpdateSchema,
  sellbirdEventSchema,
  sellbirdSimulateSchema,
  teamFollowupSchema,
} from "../../packages/shared/index";
import { editor, owner, workspaceLock } from "./auth";
import { check, id, one, Problem, scope, tx, type Row, type Scope } from "./db";
import { serviceUrl } from "./n8n";
import { ingestFirstPartyEnquiry } from "./intake";

const feedKeys = z.array(
  z.object({
    workspace: z.uuid().toLowerCase(),
    token: z.string().regex(/^[A-Za-z0-9._~-]{32,256}$/),
    secret: z.string().min(32),
  }),
);

function feedConfig(workspace: string) {
  const raw = process.env.N8N_SELLBIRD_KEYS || "[]";
  try {
    const keys = feedKeys.parse(JSON.parse(raw));
    if (
      new Set(keys.map((k) => k.workspace)).size !== keys.length ||
      new Set(keys.flatMap((k) => [k.token, k.secret])).size !== keys.length * 2
    )
      return null;
    const key = keys.find((k) => k.workspace === workspace.toLowerCase());
    const base = serviceUrl(
      process.env.N8N_INTERNAL_URL || process.env.N8N_URL,
    );
    // Legacy direct provider intake stays separate from workspace-scoped n8n.
    const secret =
      key?.secret || (!keys.length ? process.env.SELLBIRD_WEBHOOK_SECRET : "");
    return {
      secret,
      trigger:
        key && base
          ? {
              url: base + "/webhook/ci360-sellbird-feed-" + key.workspace,
              token: key.token,
            }
          : null,
    };
  } catch {
    return null;
  }
}

export type SellbirdEvent = z.infer<typeof sellbirdEventSchema>;

export const DEFAULT_SALES_SKILLS = [
  {
    slug: "email-frameworks",
    title: "Email Frameworks & Tone",
    category: "email_framework",
    agentScope: "writer,sender",
    body: [
      "# CI360Degrees Email Frameworks",
      "",
      "- Write like a real account strategist sending a short, helpful note.",
      "- Keep first touches under 75 words with one concrete observation and one clear question.",
      "- Avoid generic filler ('hope this finds you well', 'circling back', 'just checking in').",
      "- Choose **AIDA** for clear growth opportunities, **PAS** for visible website/funnel friction, or **QVC** for brief executive check-ins.",
      "- Every outbound email must pass workspace approval and include a clear opt-out line.",
    ].join("\n"),
  },
  {
    slug: "signal-playbook",
    title: "Buying Signal Playbook",
    category: "signal_playbook",
    agentScope: "scout,writer",
    body: [
      "# Verified Signal Playbook",
      "",
      "- Prioritize first-party inbound enquiries and explicit quote requests above all cold signals.",
      "- When referencing a public company signal (new launch, campaign hiring, rebrand, ad landing page), mention only verified facts with source evidence.",
      "- Open with one natural observation tied to the signal — never sound like an automated scraper.",
    ].join("\n"),
  },
  {
    slug: "objection-handling",
    title: "Objection Handling (LACRC)",
    category: "objection_handling",
    agentScope: "handler",
    body: [
      "# Structured Objection Handling",
      "",
      "Use **Listen → Acknowledge → Clarify → Respond → Confirm** across the four core objection families:",
      "- **Budget:** Anchor on scoped deliverables and phased pilot options.",
      "- **Authority:** Offer a concise one-page brief the stakeholder can forward internally.",
      "- **Timing:** Confirm the exact quarter or trigger event and set a respectful follow-up reminder.",
      "- **Need:** Ask one clarifying question; if there is no fit, close politely and respect opt-outs immediately.",
    ].join("\n"),
  },
  {
    slug: "lead-qualification",
    title: "Lead Qualification & ICP Scoring",
    category: "lead_qualification",
    agentScope: "scout",
    body: [
      "# Lead Qualification Rubric",
      "",
      "- Screen with **BANT** (Budget, Authority, Need, Timeline) and score ICP fit from 1 to 10.",
      "- Keep every genuine inbound enquiry visible to the assigned rep regardless of automated score.",
      "- Flag competing identity matches or missing domain evidence for human review rather than guessing.",
      "- Document explicit disqualification reasons cleanly so reporting stays accurate.",
    ].join("\n"),
  },
  {
    slug: "offer-strategy",
    title: "Offer Ladder & Positioning",
    category: "offer_strategy",
    agentScope: "writer,handler",
    body: [
      "# Agency Offer Ladder",
      "",
      "1. **First touch:** Start a genuine conversation — never lead with a hard discount or full proposal.",
      "2. **Engaged reply:** Offer a focused diagnostic, website/ad audit, or 15-minute scoping call.",
      "3. **Qualified opportunity:** Issue a versioned quote with clear scope, deliverables, and approval-controlled pricing.",
    ].join("\n"),
  },
  {
    slug: "sales-methodology",
    title: "Pipeline & Ethical Boundaries",
    category: "sales_methodology",
    agentScope: "writer,handler",
    body: [
      "# CI360Degrees Sales Methodology",
      "",
      "- Follow the agency pipeline strictly: **Suspect → Prospect → Approach → Negotiation → Closure → Order**.",
      "- Re-verify consent, suppression, quiet hours, and approval status before any outbound send.",
      "- An opt-out or objection always wins over a scheduled sequence and cancels pending promotional steps.",
    ].join("\n"),
  },
  {
    slug: "linkedin-outreach",
    title: "Manual LinkedIn Guidelines",
    category: "linkedin_outreach",
    agentScope: "scout,linkedin",
    body: [
      "# Human-Sent LinkedIn Outreach",
      "",
      "- Generate short, personalized connection notes and follow-up drafts as manual tasks for reps.",
      "- Never automate LinkedIn actions or use fake identities.",
      "- Respect connection limits, reply transparently if asked, and log outcomes in the CRM.",
    ].join("\n"),
  },
] as const;

export function signSellbirdPayload(
  secretValue: string,
  rawBody: string | Buffer,
  timestampSec = Math.floor(Date.now() / 1000),
) {
  const body = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : rawBody;
  const sig = createHmac("sha256", secretValue)
    .update(`${timestampSec}.${body}`)
    .digest("hex");
  return `t=${timestampSec},v1=${sig}`;
}

export function verifySellbirdSignature(
  secretValue: string,
  rawBody: string | Buffer,
  header: string | undefined,
  nowSec = Math.floor(Date.now() / 1000),
): { ok: true; timestamp: number } | { ok: false; reason: string } {
  if (!secretValue)
    return { ok: false, reason: "Webhook secret not configured" };
  if (!header)
    return { ok: false, reason: "Missing Sellbird-Signature header" };
  const parts = Object.fromEntries(
    header
      .split(",")
      .map((kv) => kv.trim().split("="))
      .filter((pair) => pair.length === 2)
      .map(([k, v]) => [k.trim(), v.trim()]),
  );
  const ts = Number(parts.t);
  const v1 = parts.v1 || "";
  if (!Number.isInteger(ts) || !/^[a-f0-9]{64}$/i.test(v1)) {
    return { ok: false, reason: "Malformed Sellbird-Signature header" };
  }
  if (Math.abs(nowSec - ts) > 300) {
    return {
      ok: false,
      reason: "Sellbird-Signature timestamp outside 5-minute window",
    };
  }
  const body = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : rawBody;
  const expectedHex = createHmac("sha256", secretValue)
    .update(`${ts}.${body}`)
    .digest("hex");
  const actual = Buffer.from(v1.toLowerCase(), "hex");
  const expected = Buffer.from(expectedHex, "hex");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return { ok: false, reason: "Invalid Sellbird-Signature" };
  }
  return { ok: true, timestamp: ts };
}

export async function ensureDefaultSkills(s: Scope) {
  const existing = await s.first(
    "SELECT COUNT(*) AS n FROM sales_skills WHERE w=?",
    [],
  );
  if (Number(existing?.n || 0) > 0) return;
  for (const sk of DEFAULT_SALES_SKILLS) {
    await s.db.execute(
      `INSERT IGNORE INTO sales_skills(w,id,slug,title,category,agentScope,body,active,updatedAt)
       VALUES(?,?,?,?,?,?,?,1,NOW(3))`,
      [s.w, id(), sk.slug, sk.title, sk.category, sk.agentScope, sk.body],
    );
  }
}

export async function activeSkillsForScope(s: Scope, agentName: string) {
  await ensureDefaultSkills(s);
  const rows = await s.list(
    "SELECT id,slug,title,category,agentScope,body FROM sales_skills WHERE w=? AND active=1 ORDER BY created ASC",
    [],
  );
  return rows.filter((r) =>
    String(r.agentScope || "")
      .split(",")
      .map((x) => x.trim().toLowerCase())
      .includes(agentName.toLowerCase()),
  );
}

function summarizeEvent(ev: SellbirdEvent): {
  summary: string;
  needsReview: boolean;
} {
  const person = ev.data.person;
  const who = person?.name || person?.email || person?.company || "Contact";
  switch (ev.type) {
    case "lead.created":
      return {
        summary: `New lead ${who}${person?.company ? ` (${person.company})` : ""}${ev.data.found_via ? ` via ${ev.data.found_via}` : ""}`,
        needsReview: false,
      };
    case "reply.received": {
      const snippet = (ev.data.text || "").slice(0, 140);
      return {
        summary: `Reply from ${who}${ev.data.intent ? ` [${ev.data.intent}]` : ""}${snippet ? `: ${snippet}` : ""}`,
        needsReview: ev.data.needs_you !== false,
      };
    }
    case "meeting.booked": {
      const when = ev.data.meeting?.starts_at
        ? ` at ${ev.data.meeting.starts_at}`
        : "";
      const cancelled = ev.data.emails_cancelled
        ? ` · ${ev.data.emails_cancelled} queued email(s) cancelled`
        : "";
      return {
        summary: `Meeting booked with ${who}${when}${cancelled}`,
        needsReview: false,
      };
    }
    case "stage.changed":
      return {
        summary: `${who}: stage ${ev.data.from || "unknown"} → ${ev.data.to || "unknown"}${ev.data.reason ? ` (${ev.data.reason})` : ""}`,
        needsReview: false,
      };
    case "test.ping":
      return {
        summary: ev.data.message || "Sellbird webhook test ping received",
        needsReview: false,
      };
  }
}

export async function processSellbirdEvent(
  w: string,
  event: SellbirdEvent,
  deliveryId: string,
  actorUserId: string | null,
) {
  const parsed = sellbirdEventSchema.parse(event);
  const person = parsed.data.person;
  const occurredMs = parsed.created_at
    ? Date.parse(parsed.created_at)
    : Date.now();
  const occurredAt = Number.isNaN(occurredMs)
    ? new Date()
    : new Date(occurredMs);
  const { summary, needsReview } = summarizeEvent(parsed);

  let enquiryId: string | null = null;
  if (
    parsed.type === "lead.created" &&
    person?.email &&
    person.email.includes("@")
  ) {
    const binding = {
      id: id(),
      w,
      connector: "sellbird_feed",
      formId: "sellbird-webhook",
      defaultRepId: null,
    };
    try {
      const ingested = await ingestFirstPartyEnquiry(
        binding,
        {
          eventId: deliveryId,
          formId: "sellbird-webhook",
          occurredAt: occurredAt.toISOString(),
          contact: {
            email: person.email,
            name: person.name || undefined,
            company: person.company || undefined,
          },
          service: parsed.data.found_via || "outbound_lead",
          purpose: "respond_to_quote",
          marketingOptIn: false,
        },
        undefined,
        {
          sourceTag: person.source || "sellbird",
          utmSource: "sellbird",
          utmMedium: "webhook",
          utmCampaign: parsed.data.found_via || null,
        },
      );
      enquiryId = String(ingested.body.enquiryId || "") || null;
    } catch {
      // Preserve the raw feed event even if enquiry intake rejects a malformed/suppressed lead
      enquiryId = null;
    }
  }

  return tx(async (db) => {
    const s = scope(w, db);
    await workspaceLock(db, w);
    const existing = await s.first(
      "SELECT id,enquiryId,eventType,status FROM sellbird_feed_events WHERE w=? AND deliveryId=?",
      [deliveryId],
    );
    if (existing) {
      return {
        ok: true,
        duplicate: true,
        eventId: String(existing.id),
        enquiryId: existing.enquiryId ? String(existing.enquiryId) : null,
        type: String(existing.eventType),
      };
    }

    let companyId: string | null = null;
    if (person?.company) {
      const match = await s.first(
        "SELECT id FROM companies WHERE w=? AND LOWER(name)=LOWER(?) AND archived=0 LIMIT 1",
        [person.company],
      );
      if (match?.id) companyId = String(match.id);
    }

    const rowId = id();
    await db.execute(
      `INSERT INTO sellbird_feed_events
       (w,id,deliveryId,eventType,personEmail,personName,companyName,stage,source,summary,needsReview,status,enquiryId,companyId,payloadJson,occurredAt)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        w,
        rowId,
        deliveryId,
        parsed.type,
        person?.email || "",
        person?.name || "",
        person?.company || "",
        parsed.data.to || person?.stage || "",
        person?.source || "sellbird",
        summary.slice(0, 500),
        needsReview ? 1 : 0,
        "processed",
        enquiryId,
        companyId,
        JSON.stringify(parsed),
        occurredAt,
      ],
    );
    await s.audit(`sellbird.${parsed.type}`, rowId, actorUserId);
    return {
      ok: true,
      duplicate: false,
      pong: parsed.type === "test.ping" ? true : undefined,
      eventId: rowId,
      enquiryId,
      companyId,
      type: parsed.type,
      summary,
    };
  });
}

export const sellbirdMachine = Router();

sellbirdMachine.post("/intake/sellbird/:workspaceId", async (req, res) => {
  const workspaceId = z.uuid().parse(req.params.workspaceId);
  const ws = await one("SELECT id FROM workspaces WHERE id=?", [workspaceId]);
  check(ws, "Workspace not found", 404);

  const secretValue = feedConfig(workspaceId)?.secret;
  if (!secretValue) {
    throw new Problem(503, "Sellbird webhook secret not configured");
  }
  const rawBody =
    (req as unknown as { rawBody?: Buffer }).rawBody ??
    Buffer.from(JSON.stringify(req.body || {}), "utf8");
  const sig = verifySellbirdSignature(
    secretValue,
    rawBody,
    req.get("sellbird-signature"),
  );
  if (!sig.ok) {
    throw new Problem(401, sig.reason);
  }

  const parsed = sellbirdEventSchema.parse(req.body);
  const deliveryId = (req.get("sellbird-delivery") || parsed.id)
    .trim()
    .slice(0, 160);
  const result = await processSellbirdEvent(
    workspaceId,
    parsed,
    deliveryId,
    null,
  );
  res.status(result.duplicate ? 200 : 201).json(result);
});

export const sellbirdCrm = Router();

sellbirdCrm.get("/sellbird/dashboard", async (req, res) => {
  const w = req.user.w;
  const result = await tx(async (db) => {
    const s = scope(w, db);
    await ensureDefaultSkills(s);
    const skills = await s.list(
      "SELECT id,slug,title,category,agentScope,body,active,version,updatedAt FROM sales_skills WHERE w=? ORDER BY created ASC",
      [],
    );
    const config = feedConfig(w);
    const feed = await s.list(
      `SELECT id,deliveryId,eventType,personEmail,personName,companyName,stage,source,summary,needsReview,status,enquiryId,companyId,occurredAt
       FROM sellbird_feed_events WHERE w=? ORDER BY occurredAt DESC, created DESC LIMIT 25`,
      [],
    );
    const stats = await s.first(
      `SELECT
         COUNT(*) AS totalEvents,
         SUM(CASE WHEN eventType='lead.created' THEN 1 ELSE 0 END) AS leadsFromFeed,
         SUM(CASE WHEN eventType='reply.received' AND needsReview=1 THEN 1 ELSE 0 END) AS repliesNeedingReview,
         SUM(CASE WHEN eventType='meeting.booked' THEN 1 ELSE 0 END) AS meetingsBooked
       FROM sellbird_feed_events WHERE w=?`,
      [],
    );
    return {
      skills: skills.map((r: Row) => ({
        ...r,
        active: Boolean(r.active),
      })),
      feed: feed.map((r: Row) => ({
        ...r,
        needsReview: Boolean(r.needsReview),
      })),
      summary: {
        activeSkills: skills.filter((r: Row) => Boolean(r.active)).length,
        totalSkills: skills.length,
        totalEvents: Number(stats?.totalEvents || 0),
        leadsFromFeed: Number(stats?.leadsFromFeed || 0),
        repliesNeedingReview: Number(stats?.repliesNeedingReview || 0),
        meetingsBooked: Number(stats?.meetingsBooked || 0),
      },
      webhookPath: `/intake/sellbird/${w}`,
      webhookConfigured: Boolean(config?.secret),
      n8nFeedReady: Boolean(config?.trigger),
    };
  });
  res.json(result);
});

sellbirdCrm.post("/sellbird/skills", async (req, res) => {
  owner(req.user);
  const b = salesSkillCreateSchema.parse(req.body);
  const created = await tx(async (db) => {
    const s = scope(req.user.w, db);
    await workspaceLock(db, req.user.w);
    const rowId = id();
    await db.execute(
      `INSERT INTO sales_skills(w,id,slug,title,category,agentScope,body,active,updatedAt)
       VALUES(?,?,?,?,?,?,?,?,NOW(3))`,
      [
        req.user.w,
        rowId,
        b.slug,
        b.title,
        b.category,
        b.agentScope,
        b.body,
        b.active ? 1 : 0,
      ],
    );
    await s.audit("sellbird.skill.create", rowId, req.user.id);
    return s.get("sales_skills", rowId);
  });
  res.status(201).json({ ...created, active: Boolean(created.active) });
});

sellbirdCrm.put("/sellbird/skills/:id", async (req, res) => {
  editor(req.user);
  const skillId = z.uuid().parse(req.params.id);
  const b = salesSkillUpdateSchema.parse(req.body);
  const updated = await tx(async (db) => {
    const s = scope(req.user.w, db);
    await workspaceLock(db, req.user.w);
    const existing = await s.get("sales_skills", skillId);
    const fields: Row = {
      title: b.title ?? existing.title,
      category: b.category ?? existing.category,
      agentScope: b.agentScope ?? existing.agentScope,
      body: b.body ?? existing.body,
      active: b.active === undefined ? existing.active : b.active ? 1 : 0,
      updatedAt: new Date(),
    };
    await s.update("sales_skills", skillId, fields, b.version);
    await s.audit("sellbird.skill.update", skillId, req.user.id);
    return s.get("sales_skills", skillId);
  });
  res.json({ ...updated, active: Boolean(updated.active) });
});

function sampleEvent(b: z.infer<typeof sellbirdSimulateSchema>, actor: string) {
  const nowIso = new Date().toISOString();
  const deliveryId = `sim_${b.type.replace(".", "_")}_${id().slice(0, 12)}`;
  const personName = b.personName || "Aarav Mehta";
  const personEmail =
    b.personEmail || `aarav.${deliveryId.slice(-6)}@northstar-demo.test`;
  const companyName = b.companyName || "Northstar Retail Labs";

  const payload: SellbirdEvent = {
    id: deliveryId,
    type: b.type,
    created_at: nowIso,
    api_version: "2026-11-22",
    data: {
      person: {
        id: `p_${deliveryId.slice(-8)}`,
        email: personEmail,
        name: personName,
        company: companyName,
        stage:
          b.type === "stage.changed"
            ? "Negotiation"
            : b.type === "meeting.booked"
              ? "Approach"
              : "Prospect",
        source: "sellbird_fixture",
      },
      ...(b.type === "lead.created"
        ? { found_via: b.note?.slice(0, 160) || "Website growth audit signal" }
        : {}),
      ...(b.type === "reply.received"
        ? {
            intent: "interested",
            text:
              b.note ||
              "Thanks for reaching out — can we review scope and timelines next Tuesday?",
            needs_you: true,
          }
        : {}),
      ...(b.type === "meeting.booked"
        ? {
            meeting: {
              starts_at: new Date(Date.now() + 86_400_000).toISOString(),
              title: b.note?.slice(0, 160) || "CI360Degrees Discovery Call",
            },
            emails_cancelled: 2,
          }
        : {}),
      ...(b.type === "stage.changed"
        ? {
            from: "Approach",
            to: "Negotiation",
            by: actor || "owner",
            reason: b.note || "Proposal shared after discovery",
          }
        : {}),
      ...(b.type === "test.ping"
        ? { message: b.note || "Local fixture ping verified" }
        : {}),
    },
  };

  return sellbirdEventSchema.parse(payload);
}

sellbirdCrm.post("/sellbird/feed/simulate", async (req, res) => {
  editor(req.user);
  const payload = sampleEvent(
    sellbirdSimulateSchema.parse(req.body || {}),
    req.user.name,
  );
  const result = await processSellbirdEvent(
    req.user.w,
    payload,
    payload.id,
    req.user.id,
  );
  res.status(201).json(result);
});

sellbirdCrm.post("/sellbird/feed/trigger-n8n", async (req, res) => {
  editor(req.user);
  const b = sellbirdSimulateSchema.parse(req.body || {});
  const trigger = feedConfig(req.user.w)?.trigger;
  check(trigger, "Configure the n8n Sellbird feed for this workspace", 503);
  const payload = sampleEvent(b, req.user.name);
  let result: unknown;
  try {
    const upstream = await fetch(trigger.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Sellbird-Key": trigger.token,
      },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(35000),
    });
    if (upstream.ok) result = await upstream.json();
  } catch {
    throw new Problem(
      502,
      "Could not confirm the n8n result. Check the feed before retrying.",
    );
  }
  const response = z
    .object({
      ok: z.literal(true),
      eventId: z.uuid(),
      type: z.literal(payload.type),
      summary: z.string().optional(),
      duplicate: z.boolean(),
    })
    .safeParse(result);
  check(response.success, "The n8n workflow did not confirm intake", 502);
  const saved = await scope(req.user.w).first(
    "SELECT id FROM sellbird_feed_events WHERE w=? AND id=? AND deliveryId=?",
    [response.data.eventId, payload.id],
  );
  check(saved, "Event was not recorded in this workspace", 502);
  res.status(201).json({ ok: true, via: "n8n", result: response.data });
});

sellbirdCrm.post("/sellbird/feed/:id/followup", async (req, res) => {
  const feedId = z.uuid().parse(req.params.id);
  const b = teamFollowupSchema.parse(req.body || {});
  const result = await tx(async (db) => {
    const s = scope(req.user.w, db);
    await workspaceLock(db, req.user.w);
    const ev = await s.get("sellbird_feed_events", feedId);

    const channelLabel =
      b.channel === "whatsapp"
        ? "WhatsApp"
        : b.channel.charAt(0).toUpperCase() + b.channel.slice(1);
    const nextPart = b.nextFollowUp
      ? ` · Next follow-up: ${b.nextFollowUp}`
      : "";
    const detail = `${channelLabel} update by ${req.user.name || "Team"}: ${b.outcome}${nextPart}`;

    if (b.markReviewed && ev.needsReview) {
      await db.execute(
        "UPDATE sellbird_feed_events SET needsReview=0, version=version+1 WHERE w=? AND id=?",
        [req.user.w, feedId],
      );
    }

    if (ev.enquiryId) {
      await s.add("enquiry_history", {
        enquiryId: ev.enquiryId,
        eventType: `team_${b.channel}`,
        detail: detail.slice(0, 500),
        actorId: req.user.id,
      });
      if (b.nextFollowUp) {
        await db.execute(
          "UPDATE enquiries SET nextAction=?, version=version+1 WHERE w=? AND id=?",
          [
            `Follow up via ${channelLabel} on ${b.nextFollowUp}`.slice(0, 160),
            req.user.w,
            ev.enquiryId,
          ],
        );
      }
    }

    if (ev.companyId) {
      await s.add("activities", {
        kind:
          b.channel === "call" || b.channel === "meeting" ? b.channel : "note",
        companyId: ev.companyId,
        actorId: req.user.id,
        note: detail.slice(0, 4000),
        snapshot: JSON.stringify({
          channel: b.channel,
          nextFollowUp: b.nextFollowUp || null,
          sourceFeedId: feedId,
        }),
      });
      if (b.nextFollowUp) {
        await db.execute("UPDATE tasks SET due=? WHERE w=? AND companyId=?", [
          b.nextFollowUp,
          req.user.w,
          ev.companyId,
        ]);
      }
    }

    const rowId = id();
    const deliveryId = `followup_${b.channel}_${rowId.slice(0, 12)}`;
    await db.execute(
      `INSERT INTO sellbird_feed_events
       (w,id,deliveryId,eventType,personEmail,personName,companyName,stage,source,summary,needsReview,status,enquiryId,companyId,payloadJson,occurredAt)
       VALUES(?,?,?,?,?,?,?,?,?,?,0,'processed',?,?,?,NOW(3))`,
      [
        req.user.w,
        rowId,
        deliveryId,
        `followup.${b.channel}`,
        ev.personEmail || "",
        ev.personName || "",
        ev.companyName || "",
        ev.stage || "",
        "team_update",
        detail.slice(0, 500),
        ev.enquiryId || null,
        ev.companyId || null,
        JSON.stringify({
          channel: b.channel,
          outcome: b.outcome,
          nextFollowUp: b.nextFollowUp || null,
          parentEventId: feedId,
        }),
      ],
    );
    await s.audit(`sellbird.followup.${b.channel}`, rowId, req.user.id);
    return {
      ok: true,
      eventId: rowId,
      enquiryId: ev.enquiryId || null,
      companyId: ev.companyId || null,
      summary: detail,
    };
  });
  res.status(201).json(result);
});
