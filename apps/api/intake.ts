import { Router } from "express";
import { z } from "zod";
import {
  computeBusinessDeadline,
  firstPartyEnquiry,
  intakeBinding,
  routingRuleSchema,
  type FirstPartyEnquiry,
  type RoutingRule,
} from "../../packages/shared/index";
import {
  check,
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
import { editor, owner, workspaceLock } from "./auth";

const CONNECTOR = "first_party_form";
const version = z.coerce.number().int().min(1);

function subjectDigest(email?: string | null, phone?: string | null) {
  const e = email?.trim().toLowerCase();
  if (e) return hash(e);
  const p = phone?.trim();
  if (p) return hash(p);
  return "";
}

async function getRoutingRule(s: Scope): Promise<RoutingRule> {
  const row = await s.first("SELECT * FROM routing_rules WHERE w=?", []);
  if (row) {
    return {
      zone: String(row.zone),
      workStart: String(row.workStart),
      workEnd: String(row.workEnd),
      workDays: String(row.workDays),
      slaMinutes: Number(row.slaMinutes),
      repCapacity: Number(row.repCapacity),
      fallbackQueueName: String(row.fallbackQueueName),
    };
  }
  const ws = await one("SELECT zone FROM workspaces WHERE id=?", [s.w], s.db);
  return {
    zone: String(ws?.zone || "UTC"),
    workStart: "09:00",
    workEnd: "18:00",
    workDays: "1,2,3,4,5",
    slaMinutes: 60,
    repCapacity: 5,
    fallbackQueueName: "Unassigned Fallback Queue",
  };
}

function canonicalPayloadHash(p: FirstPartyEnquiry) {
  return hash(
    JSON.stringify({
      eventId: p.eventId,
      formId: p.formId,
      occurredAt: new Date(p.occurredAt).toISOString(),
      contact: {
        email: p.contact.email || "",
        name: p.contact.name || "",
        phone: p.contact.phone || "",
        company: p.contact.company || "",
        website: p.contact.website || undefined,
      },
      service: p.service,
      purpose: p.purpose,
      marketingOptIn: p.marketingOptIn,
    }),
  );
}

function validateOccurredAt(iso: string) {
  const ms = Date.parse(iso);
  const now = Date.now();
  check(!Number.isNaN(ms), "Invalid occurredAt timestamp", 422);
  check(ms <= now + 5 * 60_000, "occurredAt cannot be in the future", 422);
  check(
    ms >= now - 5 * 365 * 86_400_000,
    "occurredAt is outside the accepted window",
    422,
  );
  return new Date(ms);
}

export type IntakeAttribution = {
  sourceTag?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
};

export async function ingestFirstPartyEnquiry(
  binding: Row,
  rawPayload: unknown,
  beforeCommit?: (s: Scope) => Promise<void>,
  attribution?: IntakeAttribution,
) {
  const parsed = firstPartyEnquiry.parse(rawPayload);
  const occurredAt = validateOccurredAt(parsed.occurredAt);
  const w = String(binding.w);
  const connector = String(binding.connector || CONNECTOR);

  if (parsed.formId !== binding.formId) {
    await scope(w).audit("intake.unknown_form", String(binding.id), null);
    throw new Problem(404, "Unknown form for authenticated binding");
  }

  // Google Ads creates no stable submission time for retries. Compare the
  // submitted values independently of our server's receipt timestamp.
  const payloadHash = canonicalPayloadHash(
    connector === "google_ads"
      ? { ...parsed, occurredAt: new Date(0).toISOString() }
      : parsed,
  );
  const eventDigest = hash(parsed.eventId).slice(0, 16);
  const digest = subjectDigest(parsed.contact.email, parsed.contact.phone);
  const primaryChannel = parsed.contact.email ? "email" : "phone";

  return tx(async (db) => {
    const s = scope(w, db);
    const workspace = await workspaceLock(db, w);
    const eventRowId = id();
    let duplicate = false;
    try {
      await db.execute(
        "INSERT INTO intake_events(w,id,connector,formId,eventId,payloadHash,occurredAt,status) VALUES(?,?,?,?,?,?,?,?)",
        [
          w,
          eventRowId,
          connector,
          parsed.formId,
          parsed.eventId,
          payloadHash,
          occurredAt,
          "accepted",
        ],
      );
    } catch (e) {
      if ((e as { errno?: number }).errno !== 1062) throw e;
      duplicate = true;
    }

    if (duplicate) {
      const existing = await s.first(
        "SELECT * FROM intake_events WHERE w=? AND connector=? AND eventId=? FOR UPDATE",
        [connector, parsed.eventId],
      );
      check(existing, "Duplicate event state unavailable", 409);

      if (existing.payloadHash === payloadHash) {
        // Withdrawal & current status ALWAYS survive replay without re-queuing
        const enquiry = await s.get("enquiries", existing.enquiryId);
        await s.add("enquiry_history", {
          enquiryId: enquiry.id,
          eventType: "duplicate_replayed",
          detail: `Idempotent replay received for ${connector}:${parsed.formId} (ref ${eventDigest}); preserved status ${enquiry.status}.`,
          actorId: null,
        });
        await s.audit("intake.replayed", enquiry.id, null);
        return {
          statusCode: 200,
          body: {
            duplicate: true,
            enquiryId: enquiry.id,
            status: enquiry.status,
            permissionStatus: enquiry.permissionStatus,
            queueStatus: enquiry.queueStatus,
            repId: enquiry.repId,
            contactId: enquiry.contactId,
            responseDueAt: enquiry.responseDueAt,
            nextAction: enquiry.nextAction,
          },
        };
      }

      const quarantineId = await s.add("intake_quarantine", {
        connector,
        formId: parsed.formId,
        eventId: parsed.eventId,
        payloadHash,
        reason: "Conflicting payload for existing eventId",
        summary: JSON.stringify({
          connector,
          formId: parsed.formId,
          eventRef: eventDigest,
          existingPayloadHash: existing.payloadHash,
          incomingPayloadHash: payloadHash,
          service: parsed.service,
          purpose: parsed.purpose,
          marketingOptIn: parsed.marketingOptIn,
        }),
      });
      if (existing.enquiryId) {
        await s.add("enquiry_history", {
          enquiryId: existing.enquiryId,
          eventType: "payload_quarantined",
          detail: `Conflicting payload for event ref ${eventDigest} quarantined (${quarantineId}).`,
          actorId: null,
        });
      }
      await s.audit("intake.quarantined", quarantineId, null);
      return {
        statusCode: 409,
        body: {
          error: "Conflicting payload quarantined",
          quarantined: true,
          quarantineId,
        },
      };
    }

    // Link existing contact ONLY when exact normalized email uniquely matches in this workspace
    let contactId: string | null = null;
    if (parsed.contact.email) {
      const matches = await s.list(
        "SELECT id FROM contacts WHERE w=? AND LOWER(email)=? LIMIT 2",
        [parsed.contact.email],
      );
      if (matches.length === 1) contactId = matches[0].id;
    }

    // Check suppression & prior withdrawal before routing or queuing anything
    const suppressed = digest
      ? await s.first(
          "SELECT id FROM suppressions WHERE w=? AND identityHash=?",
          [digest],
        )
      : null;

    if (suppressed) {
      const declinedReason =
        "Subject is suppressed or previously withdrew consent";
      const consentEvidence = JSON.stringify({
        connector,
        formId: parsed.formId,
        eventRef: eventDigest,
        occurredAt: occurredAt.toISOString(),
        capturedAt: new Date().toISOString(),
        purpose: parsed.purpose,
        marketingOptIn: false,
        permissionStatus: "suppressed",
      });
      const enquiryId = await s.add("enquiries", {
        connector,
        formId: parsed.formId,
        eventId: parsed.eventId,
        occurredAt,
        contactId,
        contactName: parsed.contact.name || "",
        contactEmail: parsed.contact.email || "",
        contactPhone: parsed.contact.phone || "",
        companyName: parsed.contact.company || "",
        service: parsed.service,
        purpose: parsed.purpose,
        marketingOptIn: 0,
        permissionStatus: "suppressed",
        consentEvidence,
        repId: null,
        queueStatus: "declined",
        nextAction: "Declined — contact suppressed / withdrawn",
        status: "declined",
        responseDueAt: null,
        escalatedAt: null,
        declinedReason,
        sourceTag: attribution?.sourceTag || null,
        utmSource: attribution?.utmSource || null,
        utmMedium: attribution?.utmMedium || null,
        utmCampaign: attribution?.utmCampaign || null,
      });
      await db.execute(
        "UPDATE intake_events SET enquiryId=? WHERE w=? AND id=?",
        [enquiryId, w, eventRowId],
      );
      await s.add("consent_history", {
        subjectDigest: digest,
        contactId,
        enquiryId,
        channel: primaryChannel,
        purpose: parsed.purpose,
        status: "declined",
        source: `${connector}:${parsed.formId}`,
        evidence: consentEvidence,
      });
      await s.add("enquiry_history", {
        enquiryId,
        eventType: "declined_suppressed",
        detail: `${declinedReason}; zero outbox actions queued.`,
        actorId: null,
      });
      await s.audit("intake.declined", enquiryId, null);
      if (beforeCommit) await beforeCommit(s);
      return {
        statusCode: 201,
        body: {
          duplicate: false,
          enquiryId,
          status: "declined",
          permissionStatus: "suppressed",
          queueStatus: "declined",
          repId: null,
          contactId,
          responseDueAt: null,
          nextAction: "Declined — contact suppressed / withdrawn",
          declinedReason,
        },
      };
    }

    // Load workspace routing rule (time zone, business hours, SLA, rep capacity)
    const rule = await getRoutingRule(s);
    const responseDueAt = computeBusinessDeadline(
      occurredAt,
      rule.slaMinutes,
      rule,
    );

    // Capacity-aware rep assignment
    const repLoads = await s.list(
      "SELECT r.id, COUNT(e.id) openCount FROM reps r LEFT JOIN enquiries e ON e.w=r.w AND e.repId=r.id AND e.status='open' WHERE r.w=? GROUP BY r.id, r.created ORDER BY openCount ASC, r.created ASC, r.id ASC",
    );
    let repId: string | null = null;
    if (binding.defaultRepId) {
      const preferred = repLoads.find(
        (r) =>
          r.id === binding.defaultRepId &&
          Number(r.openCount) < rule.repCapacity,
      );
      if (preferred) repId = String(preferred.id);
    }
    if (!repId) {
      const available = repLoads.find(
        (r) => Number(r.openCount) < rule.repCapacity,
      );
      if (available) repId = String(available.id);
    }

    const queueStatus = repId ? "assigned" : "fallback_queue";
    const permissionStatus = parsed.marketingOptIn
      ? "marketing_allowed"
      : "reply_only";
    const purposeLabel = parsed.purpose.replace(/_/g, " ");
    const nextAction = repId
      ? `Respond to ${parsed.service} (${purposeLabel}) — ${parsed.marketingOptIn ? "marketing permitted" : "reply only"}`
      : `${rule.fallbackQueueName}: assign representative for ${parsed.service} (${purposeLabel})`;
    const consentEvidence = JSON.stringify({
      connector,
      formId: parsed.formId,
      eventRef: eventDigest,
      occurredAt: occurredAt.toISOString(),
      capturedAt: new Date().toISOString(),
      purpose: parsed.purpose,
      marketingOptIn: parsed.marketingOptIn,
      permissionStatus,
    });

    const enquiryId = await s.add("enquiries", {
      connector,
      formId: parsed.formId,
      eventId: parsed.eventId,
      occurredAt,
      contactId,
      contactName: parsed.contact.name || "",
      contactEmail: parsed.contact.email || "",
      contactPhone: parsed.contact.phone || "",
      companyName: parsed.contact.company || "",
      service: parsed.service,
      purpose: parsed.purpose,
      marketingOptIn: parsed.marketingOptIn ? 1 : 0,
      permissionStatus,
      consentEvidence,
      repId,
      queueStatus,
      nextAction,
      status: "open",
      researchHost: parsed.contact.website
        ? new URL(parsed.contact.website).hostname
        : parsed.contact.email?.split("@").pop() || null,
      researchStatus: workspace.autoResearch ? "queued" : "off",
      responseDueAt,
      escalatedAt: null,
      declinedReason: null,
      sourceTag: attribution?.sourceTag || null,
      utmSource: attribution?.utmSource || null,
      utmMedium: attribution?.utmMedium || null,
      utmCampaign: attribution?.utmCampaign || null,
    });

    await db.execute(
      "UPDATE intake_events SET enquiryId=? WHERE w=? AND id=?",
      [enquiryId, w, eventRowId],
    );

    // Record channel & purpose consent ledger
    if (digest) {
      await s.add("consent_history", {
        subjectDigest: digest,
        contactId,
        enquiryId,
        channel: primaryChannel,
        purpose: parsed.purpose,
        status: "granted",
        source: `${connector}:${parsed.formId}`,
        evidence: consentEvidence,
      });
      await s.add("consent_history", {
        subjectDigest: digest,
        contactId,
        enquiryId,
        channel: primaryChannel,
        purpose: "marketing",
        status: parsed.marketingOptIn ? "granted" : "declined",
        source: `${connector}:${parsed.formId}`,
        evidence: consentEvidence,
      });
    }

    // Durable outbox: non-promotional acknowledgement always; promotional only when opted in
    await s.add("intake_outbox", {
      enquiryId,
      kind: "enquiry_ack",
      promotional: 0,
      status: "queued",
      attempts: 0,
      leaseUntil: null,
      lastError: null,
    });
    if (parsed.marketingOptIn) {
      await s.add("intake_outbox", {
        enquiryId,
        kind: "marketing_followup",
        promotional: 1,
        status: "queued",
        attempts: 0,
        leaseUntil: null,
        lastError: null,
      });
    }

    await s.add("enquiry_history", {
      enquiryId,
      eventType: "received",
      detail: `Captured ${parsed.service} enquiry via ${connector}:${parsed.formId} (${permissionStatus}, SLA due ${responseDueAt.toISOString()}).`,
      actorId: null,
    });
    if (contactId) {
      await s.add("enquiry_history", {
        enquiryId,
        eventType: "contact_linked",
        detail: `Linked to verified workspace contact ${contactId} by exact email match.`,
        actorId: null,
      });
    }
    await s.add("enquiry_history", {
      enquiryId,
      eventType: repId ? "assigned" : "fallback_queued",
      detail: repId
        ? `Assigned to representative ${repId} (capacity limit ${rule.repCapacity}).`
        : `No representative under capacity (${rule.repCapacity}); routed to ${rule.fallbackQueueName}.`,
      actorId: null,
    });
    await s.add("enquiry_history", {
      enquiryId,
      eventType: "outbox_queued",
      detail: parsed.marketingOptIn
        ? "Queued acknowledgement and opt-in marketing follow-up in outbox."
        : "Queued non-promotional acknowledgement action in outbox.",
      actorId: null,
    });
    await s.audit("intake.received", enquiryId, null);

    if (beforeCommit) await beforeCommit(s);

    return {
      statusCode: 201,
      body: {
        duplicate: false,
        enquiryId,
        status: "open",
        permissionStatus,
        queueStatus,
        repId,
        contactId,
        responseDueAt: responseDueAt.toISOString(),
        nextAction,
      },
    };
  });
}

export async function processIntakeOutbox(w: string) {
  const claimed = await tx(async (db) => {
    const s = scope(w, db);
    const item = await s.first(
      "SELECT * FROM intake_outbox WHERE w=? AND (status='queued' OR (status='processing' AND leaseUntil<UTC_TIMESTAMP())) AND attempts<3 ORDER BY created ASC LIMIT 1 FOR UPDATE SKIP LOCKED",
    );
    if (!item) return null;
    await s.exec(
      "UPDATE intake_outbox SET status='processing',attempts=attempts+1,leaseUntil=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 5 MINUTE),version=version+1 WHERE w=? AND id=?",
      [item.id],
    );
    return item;
  });
  if (!claimed) return { claimed: false };

  return tx(async (db) => {
    const s = scope(w, db);
    const enquiry = await s.get("enquiries", claimed.enquiryId, true);
    const digest = subjectDigest(enquiry.contactEmail, enquiry.contactPhone);
    const suppressed = digest
      ? await s.first(
          "SELECT id FROM suppressions WHERE w=? AND identityHash=?",
          [digest],
        )
      : null;
    const disallowed =
      Boolean(suppressed) ||
      enquiry.status === "withdrawn" ||
      enquiry.status === "declined" ||
      enquiry.permissionStatus === "withdrawn" ||
      enquiry.permissionStatus === "suppressed" ||
      (Boolean(claimed.promotional) && !enquiry.marketingOptIn);
    if (disallowed) {
      await s.exec(
        "UPDATE intake_outbox SET status='cancelled',leaseUntil=NULL,version=version+1 WHERE w=? AND id=?",
        [claimed.id],
      );
      await s.add("enquiry_history", {
        enquiryId: enquiry.id,
        eventType: "outbox_cancelled",
        detail: `Outbox action ${claimed.kind} cancelled due to withdrawal, suppression or permission check.`,
        actorId: null,
      });
      await s.audit("intake.outbox_cancelled", enquiry.id, null);
      return { claimed: true, status: "cancelled", enquiryId: enquiry.id };
    }

    await s.exec(
      "UPDATE intake_outbox SET status='done',leaseUntil=NULL,lastError=NULL,version=version+1 WHERE w=? AND id=?",
      [claimed.id],
    );
    await s.add("enquiry_history", {
      enquiryId: enquiry.id,
      eventType: "outbox_processed",
      detail: `Processed ${claimed.kind} (${claimed.promotional ? "opt-in marketing" : "non-promotional reply"} ready).`,
      actorId: null,
    });
    await s.audit("intake.outbox_done", enquiry.id, null);
    return { claimed: true, status: "done", enquiryId: enquiry.id };
  });
}

export async function escalateOverdueEnquiries(w: string, now = new Date()) {
  const overdue = await scope(w).list(
    "SELECT id,responseDueAt,nextAction FROM enquiries WHERE w=? AND status='open' AND responseDueAt IS NOT NULL AND responseDueAt<=? AND escalatedAt IS NULL ORDER BY responseDueAt ASC LIMIT 50",
    [now],
  );
  let escalated = 0;
  for (const row of overdue) {
    const done = await tx(async (db) => {
      const s = scope(w, db);
      const enq = await s.get("enquiries", row.id, true);
      if (enq.status !== "open" || enq.escalatedAt || !enq.responseDueAt)
        return false;
      const deadlineAt = new Date(enq.responseDueAt);
      if (+deadlineAt > +now) return false;
      try {
        await db.execute(
          "INSERT INTO enquiry_escalations(w,id,enquiryId,deadlineAt,reason) VALUES(?,?,?,?,?)",
          [
            w,
            id(),
            enq.id,
            deadlineAt,
            "Response SLA deadline exceeded without resolution",
          ],
        );
      } catch (e) {
        if ((e as { errno?: number }).errno === 1062) return false;
        throw e;
      }
      const nextAction = String("OVERDUE ESCALATION: " + enq.nextAction).slice(
        0,
        160,
      );
      await s.update("enquiries", enq.id, { escalatedAt: now, nextAction });
      await s.add("enquiry_history", {
        enquiryId: enq.id,
        eventType: "sla_escalated",
        detail: `Escalated once for missed response deadline ${deadlineAt.toISOString()}.`,
        actorId: null,
      });
      await s.audit("enquiries.escalated", enq.id, null);
      return true;
    });
    if (done) escalated++;
  }
  return { escalated };
}

export const intakeMachine = Router();
intakeMachine.post("/intake/forms", async (req, res) => {
  const token = req.get("Authorization")?.match(/^Bearer (.{32,256})$/)?.[1];
  check(token, "Invalid intake credentials", 401);
  const binding = await one(
    "SELECT * FROM intake_bindings WHERE secretHash=? AND active=1",
    [hash(token)],
  );
  check(binding, "Invalid intake credentials", 401);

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
    check(String(val) === String(binding.w), "Conflicting workspace ID", 403);
  }

  const result = await ingestFirstPartyEnquiry(binding, body);
  res.status(result.statusCode).json(result.body);
});

export const intakeCrm = Router();

intakeCrm.get("/enquiries", async (req, res) => {
  const s = scope(req.user.w);
  const [
    items,
    outbox,
    history,
    quarantine,
    bindings,
    routingRule,
    escalations,
    consentHistory,
    connectors,
    formMaps,
  ] = await Promise.all([
    s.list(
      "SELECT e.*, r.name owner, c.name linkedContact FROM enquiries e LEFT JOIN reps r ON r.w=e.w AND r.id=e.repId LEFT JOIN contacts c ON c.w=e.w AND c.id=e.contactId WHERE e.w=? ORDER BY e.created DESC",
    ),
    s.list(
      "SELECT id,enquiryId,kind,promotional,status,attempts,created FROM intake_outbox WHERE w=? ORDER BY created DESC",
    ),
    s.list(
      "SELECT id,enquiryId,eventType,detail,created FROM enquiry_history WHERE w=? ORDER BY created ASC",
    ),
    s.list(
      "SELECT id,connector,formId,eventId,reason,summary,created FROM intake_quarantine WHERE w=? ORDER BY created DESC",
    ),
    s.list(
      "SELECT id,connector,formId,label,defaultRepId,active,created,version FROM intake_bindings WHERE w=? ORDER BY created DESC",
    ),
    getRoutingRule(s),
    s.list(
      "SELECT id,enquiryId,deadlineAt,reason,created FROM enquiry_escalations WHERE w=? ORDER BY created DESC",
    ),
    s.list(
      "SELECT id,enquiryId,channel,purpose,status,source,created FROM consent_history WHERE w=? ORDER BY created DESC LIMIT 100",
    ),
    s.list(
      "SELECT id,connector,label,status,healthMessage,lastCursor,lastSyncAt,lastErrorAt,created,version FROM connector_accounts WHERE w=? ORDER BY connector ASC",
    ),
    s.list(
      "SELECT id,connector,externalFormId,service,purpose,defaultRepId,active,created,version FROM connector_form_maps WHERE w=? ORDER BY created DESC",
    ),
  ]);
  res.json({
    items,
    outbox,
    history,
    quarantine,
    bindings,
    routingRule,
    escalations,
    consentHistory,
    connectors,
    formMaps,
  });
});

intakeCrm.get("/enquiries/export", async (req, res) => {
  owner(req.user);
  const s = scope(req.user.w);
  const [
    enquiries,
    bindings,
    outbox,
    quarantine,
    history,
    consentHistory,
    escalations,
  ] = await Promise.all([
    s.list("SELECT * FROM enquiries WHERE w=? ORDER BY created DESC"),
    s.list(
      "SELECT id,connector,formId,label,defaultRepId,active,created,version FROM intake_bindings WHERE w=? ORDER BY created DESC",
    ),
    s.list("SELECT * FROM intake_outbox WHERE w=? ORDER BY created DESC"),
    s.list("SELECT * FROM intake_quarantine WHERE w=? ORDER BY created DESC"),
    s.list("SELECT * FROM enquiry_history WHERE w=? ORDER BY created ASC"),
    s.list("SELECT * FROM consent_history WHERE w=? ORDER BY created DESC"),
    s.list("SELECT * FROM enquiry_escalations WHERE w=? ORDER BY created DESC"),
  ]);
  await s.audit("enquiries.export", req.user.w, req.user.id);
  res.json({
    enquiries,
    bindings,
    outbox,
    quarantine,
    history,
    consentHistory,
    escalations,
  });
});

intakeCrm.get("/enquiries/:id", async (req, res) => {
  const key = z.uuid().parse(req.params.id);
  const s = scope(req.user.w);
  const item = await s.first(
    "SELECT e.*, r.name owner, c.name linkedContact FROM enquiries e LEFT JOIN reps r ON r.w=e.w AND r.id=e.repId LEFT JOIN contacts c ON c.w=e.w AND c.id=e.contactId WHERE e.w=? AND e.id=?",
    [key],
  );
  check(item);
  const [history, outbox, consentHistory, escalations] = await Promise.all([
    s.list(
      "SELECT id,enquiryId,eventType,detail,created FROM enquiry_history WHERE w=? AND enquiryId=? ORDER BY created ASC",
      [key],
    ),
    s.list(
      "SELECT id,enquiryId,kind,promotional,status,attempts,created FROM intake_outbox WHERE w=? AND enquiryId=? ORDER BY created DESC",
      [key],
    ),
    s.list(
      "SELECT id,enquiryId,channel,purpose,status,source,created FROM consent_history WHERE w=? AND enquiryId=? ORDER BY created ASC",
      [key],
    ),
    s.list(
      "SELECT id,enquiryId,deadlineAt,reason,created FROM enquiry_escalations WHERE w=? AND enquiryId=? ORDER BY created DESC",
      [key],
    ),
  ]);
  res.json({ ...item, history, outbox, consentHistory, escalations });
});

intakeCrm.post("/enquiries/escalate", async (req, res) => {
  editor(req.user);
  res.json(await escalateOverdueEnquiries(req.user.w));
});

intakeCrm.post("/enquiries/:id/qualify", async (req, res) => {
  editor(req.user);
  const key = z.uuid().parse(req.params.id);
  const body = z
    .object({
      score: z.coerce.number().int().min(0).max(100),
      summary: z.string().trim().min(1).max(250),
    })
    .parse(req.body);
  await tx(async (db) => {
    const s = scope(req.user.w, db);
    await s.get("enquiries", key, true);
    // Genuine inbound enquiries always stay open and visible regardless of score
    await s.update("enquiries", key, {
      qualificationScore: body.score,
      qualificationSummary: body.summary,
    });
    await s.add("enquiry_history", {
      enquiryId: key,
      eventType: "qualified",
      detail: `Qualification score ${body.score}/100 recorded; inbound enquiry remains visible.`,
      actorId: req.user.id,
    });
    await s.audit("enquiries.qualify", key, req.user.id);
  });
  res.json({ ok: true });
});

intakeCrm.post("/enquiries/:id/withdraw", async (req, res) => {
  editor(req.user);
  const key = z.uuid().parse(req.params.id);
  const ver = version.parse(req.body?.version);
  await tx(async (db) => {
    await workspaceLock(db, req.user.w);
    const s = scope(req.user.w, db);
    const existing = await s.get("enquiries", key, true);
    const evidence = JSON.parse(existing.consentEvidence || "{}");
    evidence.withdrawnAt = new Date().toISOString();
    evidence.permissionStatus = "withdrawn";
    await s.update(
      "enquiries",
      key,
      {
        status: "withdrawn",
        researchStatus: "cancelled",
        researchData: null,
        researchHost: null,
        researchLease: null,
        permissionStatus: "withdrawn",
        queueStatus: "withdrawn",
        marketingOptIn: 0,
        nextAction: "Withdrawn — do not contact",
        consentEvidence: JSON.stringify(evidence),
      },
      ver,
    );
    await s.exec(
      "UPDATE intake_outbox SET status='cancelled',leaseUntil=NULL,version=version+1 WHERE w=? AND enquiryId=? AND status IN ('queued','processing')",
      [key],
    );
    const digest = subjectDigest(existing.contactEmail, existing.contactPhone);
    if (digest) {
      await s.exec(
        "INSERT IGNORE INTO suppressions(w,id,identityHash) VALUES(?,UUID(),?)",
        [digest],
      );
      await s.add("consent_history", {
        subjectDigest: digest,
        contactId: existing.contactId || null,
        enquiryId: key,
        channel: "all",
        purpose: "marketing",
        status: "withdrawn",
        source: "manual_withdrawal",
        evidence: JSON.stringify({
          withdrawnAt: evidence.withdrawnAt,
          enquiryId: key,
        }),
      });
      // Cancel any other queued promotional outbox items for the same subject in this workspace
      if (existing.contactEmail) {
        await s.exec(
          "UPDATE intake_outbox o JOIN enquiries e ON e.w=o.w AND e.id=o.enquiryId SET o.status='cancelled',o.leaseUntil=NULL,o.version=o.version+1 WHERE o.w=? AND LOWER(e.contactEmail)=? AND o.promotional=1 AND o.status IN ('queued','processing')",
          [String(existing.contactEmail).trim().toLowerCase()],
        );
      }
    }
    if (existing.contactId) {
      await s.exec(
        "UPDATE campaigns SET status='opted out',nextAt=NULL,version=version+1 WHERE w=? AND contactId=? AND status IN ('draft','scheduled','manual')",
        [existing.contactId],
      );
    }
    await s.add("enquiry_history", {
      enquiryId: key,
      eventType: "withdrawn",
      detail:
        "Consent withdrawn; suppression recorded and pending outbox actions cancelled.",
      actorId: req.user.id,
    });
    await s.audit("enquiries.withdraw", key, req.user.id);
  });
  res.json({ ok: true });
});

intakeCrm.get("/routing-rules", async (req, res) => {
  res.json(await getRoutingRule(scope(req.user.w)));
});

intakeCrm.post("/routing-rules", async (req, res) => {
  owner(req.user);
  const parsed = routingRuleSchema.parse(req.body);
  await tx(async (db) => {
    const s = scope(req.user.w, db);
    const existing = await s.first(
      "SELECT id FROM routing_rules WHERE w=?",
      [],
    );
    if (existing) {
      await s.update("routing_rules", existing.id, parsed);
    } else {
      await s.add("routing_rules", parsed);
    }
    await s.audit("routing_rules.save", req.user.w, req.user.id);
  });
  res.json({ ok: true });
});

intakeCrm.post("/suppressions", async (req, res) => {
  editor(req.user);
  const body = z
    .object({
      email: z.email().max(254).optional(),
      phone: z.string().trim().min(3).max(50).optional(),
      reason: z.string().trim().max(120).default("manual_suppression"),
    })
    .refine((b) => Boolean(b.email || b.phone), "Provide email or phone")
    .parse(req.body);
  const digest = subjectDigest(body.email, body.phone);
  await tx(async (db) => {
    await workspaceLock(db, req.user.w);
    const s = scope(req.user.w, db);
    await s.exec(
      "INSERT IGNORE INTO suppressions(w,id,identityHash) VALUES(?,UUID(),?)",
      [digest],
    );
    await s.add("consent_history", {
      subjectDigest: digest,
      contactId: null,
      enquiryId: null,
      channel: body.email ? "email" : "phone",
      purpose: "all",
      status: "suppressed",
      source: body.reason,
      evidence: JSON.stringify({
        recordedAt: new Date().toISOString(),
        reason: body.reason,
      }),
    });
    if (body.email) {
      await s.exec(
        "UPDATE intake_outbox o JOIN enquiries e ON e.w=o.w AND e.id=o.enquiryId SET o.status='cancelled',o.leaseUntil=NULL,o.version=o.version+1 WHERE o.w=? AND LOWER(e.contactEmail)=? AND o.promotional=1 AND o.status IN ('queued','processing')",
        [body.email.trim().toLowerCase()],
      );
    }
    await s.audit("suppressions.add", req.user.w, req.user.id);
  });
  res.json({ ok: true });
});

intakeCrm.get("/intake-bindings", async (req, res) => {
  const s = scope(req.user.w);
  res.json(
    await s.list(
      "SELECT id,connector,formId,label,defaultRepId,active,created,version FROM intake_bindings WHERE w=? ORDER BY created DESC",
    ),
  );
});

intakeCrm.post("/intake-bindings", async (req, res) => {
  owner(req.user);
  const parsed = intakeBinding.parse(req.body);
  const token = secret();
  const createdId = await tx(async (db) => {
    const s = scope(req.user.w, db);
    if (parsed.defaultRepId) await s.get("reps", parsed.defaultRepId);
    const bid = await s.add("intake_bindings", {
      connector: CONNECTOR,
      formId: parsed.formId,
      label: parsed.label,
      secretHash: hash(token),
      defaultRepId: parsed.defaultRepId || null,
      active: 1,
    });
    await s.audit("intake_bindings.create", bid, req.user.id);
    return bid;
  });
  res.json({
    id: createdId,
    formId: parsed.formId,
    label: parsed.label,
    token,
  });
});

intakeCrm.post("/intake-bindings/:id/revoke", async (req, res) => {
  owner(req.user);
  const key = z.uuid().parse(req.params.id);
  await tx(async (db) => {
    const s = scope(req.user.w, db);
    await s.update("intake_bindings", key, { active: 0 });
    await s.audit("intake_bindings.revoke", key, req.user.id);
  });
  res.json({ ok: true });
});
