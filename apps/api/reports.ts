import { Router } from "express";
import { z } from "zod";
import {
  attributionRules,
  paymentReceiptSchema,
  reportSnapshotSchema,
} from "../../packages/shared/index";
import { check, scope, tx, type Scope } from "./db";
import { editor, owner } from "./auth";

async function buildAttributionSummary(
  s: Scope,
  attributionRule: (typeof attributionRules)[number] = "first_touch",
  includeFinancials = true,
) {
  const [
    evRow,
    enqAgg,
    leadAgg,
    mtgRow,
    dealAgg,
    invAgg,
    rcptAgg,
    bySource,
    missingUtmRow,
    missingSlaRow,
  ] = await Promise.all([
    s.first(
      "SELECT COUNT(DISTINCT id) n FROM intake_events WHERE w=? AND status='accepted'",
    ),
    s.first(
      "SELECT COUNT(DISTINCT id) total, SUM(CASE WHEN repId IS NOT NULL THEN 1 ELSE 0 END) assigned, SUM(CASE WHEN queueStatus='fallback_queue' THEN 1 ELSE 0 END) fallback, SUM(CASE WHEN status!='declined' THEN 1 ELSE 0 END) accepted, AVG(CASE WHEN responseDueAt IS NOT NULL THEN TIMESTAMPDIFF(MINUTE, occurredAt, responseDueAt) ELSE NULL END) avgSlaMin FROM enquiries WHERE w=?",
    ),
    s.first(
      "SELECT COUNT(*) n FROM candidates WHERE w=? AND status='imported'",
    ),
    s.first(
      "SELECT COUNT(*) n FROM appointments WHERE w=? AND status!='cancelled'",
    ),
    s.first(
      "SELECT COUNT(*) n, COALESCE(SUM(total),0) total FROM quotes WHERE w=? AND status='signed'",
    ),
    s.first(
      "SELECT COUNT(*) n, COALESCE(SUM(amount),0) total FROM draft_invoices WHERE w=?",
    ),
    s.first(
      "SELECT COUNT(*) n, COALESCE(SUM(amount),0) total FROM payment_receipts WHERE w=?",
    ),
    s.list(
      "SELECT connector, COALESCE(NULLIF(utmSource,''), 'unattributed') source, COUNT(*) enquiries, SUM(CASE WHEN repId IS NOT NULL THEN 1 ELSE 0 END) assigned FROM enquiries WHERE w=? GROUP BY connector, source ORDER BY enquiries DESC",
    ),
    s.first(
      "SELECT COUNT(*) n FROM enquiries WHERE w=? AND (utmSource IS NULL OR utmSource='')",
    ),
    s.first(
      "SELECT COUNT(*) n FROM enquiries WHERE w=? AND responseDueAt IS NULL",
    ),
  ]);

  const missingData: string[] = [];
  const missingUtm = Number(missingUtmRow?.n || 0);
  const missingSla = Number(missingSlaRow?.n || 0);
  const signedDeals = Number(dealAgg?.n || 0);
  const receiptsCount = Number(rcptAgg?.n || 0);

  if (missingUtm > 0)
    missingData.push(
      `${missingUtm} enquir${missingUtm === 1 ? "y" : "ies"} missing UTM source tag`,
    );
  if (missingSla > 0)
    missingData.push(
      `${missingSla} enquir${missingSla === 1 ? "y" : "ies"} missing response SLA deadline`,
    );
  if (signedDeals > receiptsCount)
    missingData.push(
      `${signedDeals - receiptsCount} signed deal(s) without recorded payment receipt yet`,
    );

  return {
    attributionRule,
    financialDetailsRedacted: !includeFinancials,
    totals: {
      sourceEvents: Number(evRow?.n || 0),
      uniqueEnquiries: Number(enqAgg?.total || 0),
      assignedEnquiries: Number(enqAgg?.assigned || 0),
      fallbackQueue: Number(enqAgg?.fallback || 0),
      acceptedLeads:
        Number(enqAgg?.accepted || 0) + Number(leadAgg?.n || 0),
      avgResponseTargetMinutes:
        enqAgg?.avgSlaMin !== null && enqAgg?.avgSlaMin !== undefined
          ? Math.round(Number(enqAgg.avgSlaMin))
          : null,
      meetings: Number(mtgRow?.n || 0),
      signedDeals,
      signedValue: includeFinancials ? Number(dealAgg?.total || 0) : null,
      invoicesCount: Number(invAgg?.n || 0),
      invoicesTotal: includeFinancials ? Number(invAgg?.total || 0) : null,
      receiptsCount,
      receiptsTotal: includeFinancials ? Number(rcptAgg?.total || 0) : null,
    },
    bySource,
    missingData,
  };
}

export const reportsCrm = Router();

reportsCrm.get("/reports/attribution", async (req, res) => {
  const rule = z
    .enum(attributionRules)
    .default("first_touch")
    .parse(req.query.rule);
  const includeFinancials = req.user.role !== "member";
  const s = scope(req.user.w);
  const [summary, snapshots] = await Promise.all([
    buildAttributionSummary(s, rule, includeFinancials),
    s.list(
      "SELECT id,periodStart,periodEnd,attributionRule,status,approvedBy,approvedAt,created FROM report_snapshots WHERE w=? ORDER BY created DESC",
    ),
  ]);
  res.json({ ...summary, snapshots });
});

reportsCrm.post("/reports/snapshots", async (req, res) => {
  editor(req.user);
  const parsed = reportSnapshotSchema.parse(req.body);
  check(
    parsed.periodEnd >= parsed.periodStart,
    "periodEnd must be on or after periodStart",
    422,
  );
  const out = await tx(async (db) => {
    const s = scope(req.user.w, db);
    const existing = await s.first(
      "SELECT id,status FROM report_snapshots WHERE w=? AND periodStart=? AND periodEnd=? AND attributionRule=?",
      [parsed.periodStart, parsed.periodEnd, parsed.attributionRule],
    );
    if (existing) {
      return { duplicate: true, id: existing.id, status: existing.status };
    }
    const summary = await buildAttributionSummary(
      s,
      parsed.attributionRule,
      true,
    );
    const snapId = await s.add("report_snapshots", {
      periodStart: parsed.periodStart,
      periodEnd: parsed.periodEnd,
      attributionRule: parsed.attributionRule,
      status: "frozen",
      summaryJson: JSON.stringify(summary),
      approvedBy: null,
      approvedAt: null,
    });
    await s.audit("reports.freeze", snapId, req.user.id);
    return { duplicate: false, id: snapId, status: "frozen" };
  });
  res.json(out);
});

reportsCrm.get("/reports/snapshots/:id", async (req, res) => {
  const key = z.uuid().parse(req.params.id);
  const row = await scope(req.user.w).get("report_snapshots", key);
  const includeFinancials = req.user.role !== "member";
  const summary = JSON.parse(row.summaryJson || "{}");
  if (!includeFinancials && summary.totals) {
    summary.financialDetailsRedacted = true;
    summary.totals.signedValue = null;
    summary.totals.invoicesTotal = null;
    summary.totals.receiptsTotal = null;
  }
  res.json({
    id: row.id,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    attributionRule: row.attributionRule,
    status: row.status,
    approvedAt: row.approvedAt,
    summary,
  });
});

reportsCrm.post("/reports/snapshots/:id/approve", async (req, res) => {
  owner(req.user);
  const key = z.uuid().parse(req.params.id);
  await tx(async (db) => {
    const s = scope(req.user.w, db);
    const row = await s.get("report_snapshots", key, true);
    check(row.status === "frozen", "Snapshot already approved", 409);
    await s.update("report_snapshots", key, {
      status: "approved_to_share",
      approvedBy: req.user.id,
      approvedAt: new Date(),
    });
    await s.audit("reports.approve_share", key, req.user.id);
  });
  res.json({ ok: true });
});

reportsCrm.get("/reports/export", async (req, res) => {
  owner(req.user);
  const s = scope(req.user.w);
  const [summary, snapshots, receipts] = await Promise.all([
    buildAttributionSummary(s, "first_touch", true),
    s.list("SELECT * FROM report_snapshots WHERE w=? ORDER BY created DESC"),
    s.list("SELECT * FROM payment_receipts WHERE w=? ORDER BY receivedAt DESC"),
  ]);
  await s.audit("reports.export", req.user.w, req.user.id);
  res.json({ summary, snapshots, receipts });
});

reportsCrm.post("/invoices/:id/receipts", async (req, res) => {
  owner(req.user);
  const invoiceId = z.uuid().parse(req.params.id);
  const parsed = paymentReceiptSchema.parse(req.body);
  const out = await tx(async (db) => {
    const s = scope(req.user.w, db);
    await s.get("draft_invoices", invoiceId, true);
    const existing = await s.first(
      "SELECT id,amount,currency FROM payment_receipts WHERE w=? AND receiptKey=?",
      [parsed.receiptKey],
    );
    if (existing) {
      return { duplicate: true, id: existing.id };
    }
    const receiptId = await s.add("payment_receipts", {
      invoiceId,
      receiptKey: parsed.receiptKey,
      amount: parsed.amount,
      currency: parsed.currency,
      receivedAt: new Date(parsed.receivedAt),
    });
    await s.update("draft_invoices", invoiceId, { status: "paid" });
    await s.audit("receipts.record", receiptId, req.user.id);
    return { duplicate: false, id: receiptId };
  });
  res.json(out);
});
