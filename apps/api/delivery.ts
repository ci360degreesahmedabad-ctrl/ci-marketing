import { Router } from "express";
import { z } from "zod";
import {
  buildScopedBrief,
  quoteAcceptSchema,
  quoteSchema,
  type ServiceLine,
} from "../../packages/shared/index";
import { check, scope, tx } from "./db";
import { editor, owner, workspaceLock } from "./auth";

const EDITOR_MAX_DISCOUNT_PCT = 10;

export const deliveryCrm = Router();

deliveryCrm.get("/delivery", async (req, res) => {
  const s = scope(req.user.w);
  const [quotes, projects, kickoffs, invoices] = await Promise.all([
    s.list(
      "SELECT q.*, c.name companyName FROM quotes q JOIN companies c ON c.w=q.w AND c.id=q.companyId WHERE q.w=? ORDER BY q.created DESC",
    ),
    s.list(
      "SELECT p.*, c.name companyName FROM projects p JOIN companies c ON c.w=p.w AND c.id=p.companyId WHERE p.w=? ORDER BY p.created DESC",
    ),
    s.list("SELECT * FROM project_kickoffs WHERE w=? ORDER BY created DESC"),
    s.list(
      "SELECT i.*, c.name companyName FROM draft_invoices i JOIN companies c ON c.w=i.w AND c.id=i.companyId WHERE i.w=? ORDER BY i.created DESC",
    ),
  ]);
  res.json({ quotes, projects, kickoffs, invoices });
});

deliveryCrm.post("/quotes", async (req, res) => {
  editor(req.user);
  const parsed = quoteSchema.parse(req.body);
  const total = Number(
    (parsed.subtotal * (1 - parsed.discountPct / 100)).toFixed(2),
  );
  const needsOwnerApproval =
    parsed.discountPct > EDITOR_MAX_DISCOUNT_PCT && req.user.role !== "owner";
  const status = needsOwnerApproval ? "pending_discount_approval" : "approved";

  const out = await tx(async (db) => {
    await workspaceLock(db, req.user.w);
    const s = scope(req.user.w, db);
    const company = await s.get("companies", parsed.companyId);
    check(!company.archived, "Archived company", 409);

    const latest = await s.first(
      "SELECT MAX(versionNo) maxV FROM quotes WHERE w=? AND quoteNumber=?",
      [parsed.quoteNumber],
    );
    const versionNo = Number(latest?.maxV || 0) + 1;

    await s.exec(
      "UPDATE quotes SET status='superseded',version=version+1 WHERE w=? AND quoteNumber=? AND status IN ('draft','approved','pending_discount_approval')",
      [parsed.quoteNumber],
    );

    const quoteId = await s.add("quotes", {
      companyId: parsed.companyId,
      quoteNumber: parsed.quoteNumber,
      versionNo,
      serviceLine: parsed.serviceLine,
      subtotal: parsed.subtotal,
      discountPct: parsed.discountPct,
      total,
      currency: parsed.currency,
      scopeSummary: parsed.scopeSummary,
      status,
      discountApprovedBy:
        parsed.discountPct > EDITOR_MAX_DISCOUNT_PCT && req.user.role === "owner"
          ? req.user.id
          : null,
      acceptanceEventId: null,
      acceptanceEvidence: null,
      signedAt: null,
    });

    if (["Suspect", "Prospect", "Approach"].includes(company.stage)) {
      await s.update("companies", parsed.companyId, { stage: "Negotiation" });
    }
    await s.audit("quotes.create", quoteId, req.user.id);
    return { id: quoteId, versionNo, total, status };
  });

  res.json(out);
});

deliveryCrm.post("/quotes/:id/approve-discount", async (req, res) => {
  owner(req.user);
  const key = z.uuid().parse(req.params.id);
  await tx(async (db) => {
    await workspaceLock(db, req.user.w);
    const s = scope(req.user.w, db);
    const q = await s.get("quotes", key, true);
    check(
      q.status === "pending_discount_approval",
      "Quote is not awaiting discount approval",
      409,
    );
    await s.update("quotes", key, {
      status: "approved",
      discountApprovedBy: req.user.id,
    });
    await s.audit("quotes.approve_discount", key, req.user.id);
  });
  res.json({ ok: true });
});

deliveryCrm.post("/quotes/:id/accept", async (req, res) => {
  editor(req.user);
  const key = z.uuid().parse(req.params.id);
  const parsed = quoteAcceptSchema.parse(req.body);

  const out = await tx(async (db) => {
    await workspaceLock(db, req.user.w);
    const s = scope(req.user.w, db);
    const q = await s.get("quotes", key, true);

    // Idempotent duplicate signed event -> return exact original project/kickoff/invoice
    if (q.status === "signed") {
      check(
        q.acceptanceEventId === parsed.eventId,
        "Quote already signed with a different acceptance event",
        409,
      );
      const proj = await s.first(
        "SELECT id FROM projects WHERE w=? AND quoteId=?",
        [key],
      );
      const kickoff = proj
        ? await s.first(
            "SELECT id FROM project_kickoffs WHERE w=? AND projectId=?",
            [proj.id],
          )
        : null;
      const inv = await s.first(
        "SELECT id FROM draft_invoices WHERE w=? AND quoteId=?",
        [key],
      );
      return {
        duplicate: true,
        quoteId: key,
        projectId: proj?.id || null,
        kickoffId: kickoff?.id || null,
        invoiceId: inv?.id || null,
      };
    }

    check(
      q.status === "approved",
      q.status === "pending_discount_approval"
        ? "Owner discount approval required before acceptance"
        : "Only approved quote versions can be signed",
      409,
    );

    const company = await s.get("companies", q.companyId, true);
    const signedAt = new Date(parsed.acceptedAt);
    const evidence = JSON.stringify({
      eventId: parsed.eventId,
      acceptedBy: parsed.acceptedBy,
      method: parsed.method,
      acceptedAt: signedAt.toISOString(),
      quoteNumber: q.quoteNumber,
      versionNo: q.versionNo,
    });

    await s.update("quotes", key, {
      status: "signed",
      acceptanceEventId: parsed.eventId,
      acceptanceEvidence: evidence,
      signedAt,
    });

    // Advance company cleanly to Order / won (preserving 6-stage pipeline)
    await s.update("companies", q.companyId, {
      stage: "Order",
      status: "won",
      lastAt: signedAt,
    });

    const brief = buildScopedBrief(
      q.serviceLine as ServiceLine,
      String(company.name),
      String(q.scopeSummary),
    );

    const projectId = await s.add("projects", {
      companyId: q.companyId,
      quoteId: key,
      serviceLine: q.serviceLine,
      title: `${company.name} — ${q.serviceLine.toUpperCase()} (${q.quoteNumber} v${q.versionNo})`,
      briefJson: JSON.stringify(brief),
      status: "kickoff_scheduled",
      publishApproved: 0,
      spendApproved: 0,
    });

    const kickoffId = await s.add("project_kickoffs", {
      projectId,
      title: `Kickoff: ${company.name} (${q.serviceLine})`,
      checklistJson: JSON.stringify([
        "Confirm scope & acceptance evidence",
        "Assign delivery lead & timeline",
        "Verify approval gates for publication, billing and spend",
      ]),
      status: "scheduled",
    });

    const invoiceId = await s.add("draft_invoices", {
      companyId: q.companyId,
      projectId,
      quoteId: key,
      amount: q.total,
      currency: q.currency,
      status: "draft",
      billingApprovedBy: null,
    });

    await s.audit("quotes.accepted", key, req.user.id);
    return {
      duplicate: false,
      quoteId: key,
      projectId,
      kickoffId,
      invoiceId,
    };
  });

  res.json(out);
});

deliveryCrm.post("/invoices/:id/approve-billing", async (req, res) => {
  owner(req.user);
  const key = z.uuid().parse(req.params.id);
  await tx(async (db) => {
    const s = scope(req.user.w, db);
    const inv = await s.get("draft_invoices", key, true);
    check(inv.status === "draft", "Invoice already approved or paid", 409);
    await s.update("draft_invoices", key, {
      status: "approved_for_billing",
      billingApprovedBy: req.user.id,
    });
    await s.audit("invoices.approve_billing", key, req.user.id);
  });
  res.json({ ok: true });
});

deliveryCrm.post("/projects/:id/approve-controls", async (req, res) => {
  owner(req.user);
  const key = z.uuid().parse(req.params.id);
  const parsed = z
    .object({
      publishApproved: z.boolean().optional(),
      spendApproved: z.boolean().optional(),
    })
    .parse(req.body);
  await tx(async (db) => {
    const s = scope(req.user.w, db);
    await s.get("projects", key, true);
    await s.update("projects", key, {
      ...(parsed.publishApproved !== undefined
        ? { publishApproved: parsed.publishApproved ? 1 : 0 }
        : {}),
      ...(parsed.spendApproved !== undefined
        ? { spendApproved: parsed.spendApproved ? 1 : 0 }
        : {}),
    });
    await s.audit("projects.approve_controls", key, req.user.id);
  });
  res.json({ ok: true });
});
