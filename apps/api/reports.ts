import { Router } from "express";
import { z } from "zod";
import {
  attributionRules,
  paymentReceiptSchema,
  reportSnapshotSchema,
} from "../../packages/shared/index";
import { check, scope, tx, type Scope } from "./db";
import { editor, owner, workspaceLock } from "./auth";

type Period = { periodStart: string; periodEnd: string };
function periodOf(query: Record<string, unknown>): Period | undefined {
  if (query.periodStart === undefined && query.periodEnd === undefined) return;
  const { periodStart, periodEnd } = reportSnapshotSchema
    .pick({ periodStart: true, periodEnd: true })
    .parse(query);
  check(
    periodStart <= periodEnd &&
      periodEnd < "9999-12-31" &&
      periodStart >= "1000-01-01",
    "Invalid reporting period",
    422,
  );
  return { periodStart, periodEnd };
}
function within(period: Period | undefined, column: string) {
  return period
    ? " AND " + column + ">=? AND " + column + "<DATE_ADD(?,INTERVAL 1 DAY)"
    : "";
}
function dates(period?: Period) {
  return period ? [period.periodStart, period.periodEnd] : [];
}
async function buildAttributionSummary(
  s: Scope,
  attributionRule: (typeof attributionRules)[number] = "first_touch",
  includeFinancials = true,
  period?: Period,
) {
  const param = dates(period);
  const metric = (column: string, sql: string) =>
    s.first(sql + within(period, column), param);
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
    unpaidRow,
  ] = await Promise.all([
    metric(
      "occurredAt",
      "SELECT COUNT(DISTINCT id) n FROM intake_events WHERE w=? AND status='accepted'",
    ),
    metric(
      "occurredAt",
      "SELECT COUNT(DISTINCT id) total, SUM(CASE WHEN repId IS NOT NULL THEN 1 ELSE 0 END) assigned, SUM(CASE WHEN queueStatus='fallback_queue' THEN 1 ELSE 0 END) fallback, SUM(CASE WHEN status!='declined' THEN 1 ELSE 0 END) accepted, AVG(CASE WHEN responseDueAt IS NOT NULL THEN TIMESTAMPDIFF(MINUTE, occurredAt, responseDueAt) ELSE NULL END) avgSlaMin FROM enquiries WHERE w=?",
    ),
    metric(
      "created",
      "SELECT COUNT(*) n FROM candidates WHERE w=? AND status='imported'",
    ),
    metric(
      "scheduledAt",
      "SELECT COUNT(*) n FROM appointments WHERE w=? AND status!='cancelled'",
    ),
    metric(
      "signedAt",
      "SELECT COUNT(*) n, COUNT(DISTINCT currency) currencies, MIN(currency) currency, COALESCE(SUM(total),0) total FROM quotes WHERE w=? AND status='signed'",
    ),
    metric(
      "created",
      "SELECT COUNT(*) n, COUNT(DISTINCT currency) currencies, MIN(currency) currency, COALESCE(SUM(amount),0) total FROM draft_invoices WHERE w=?",
    ),
    metric(
      "receivedAt",
      "SELECT COUNT(*) n, COUNT(DISTINCT currency) currencies, MIN(currency) currency, COALESCE(SUM(amount),0) total FROM payment_receipts WHERE w=?",
    ),
    s.list(
      "SELECT connector, COALESCE(NULLIF(utmSource,''), 'unattributed') source, COUNT(*) enquiries, SUM(CASE WHEN repId IS NOT NULL THEN 1 ELSE 0 END) assigned FROM enquiries WHERE w=?" +
        within(period, "occurredAt") +
        " GROUP BY connector, source ORDER BY enquiries DESC",
      param,
    ),
    metric(
      "occurredAt",
      "SELECT COUNT(*) n FROM enquiries WHERE w=? AND (utmSource IS NULL OR utmSource='')",
    ),
    metric(
      "occurredAt",
      "SELECT COUNT(*) n FROM enquiries WHERE w=? AND responseDueAt IS NULL",
    ),
    s.first(
      "SELECT COUNT(*) n FROM quotes q WHERE q.w=? AND q.status='signed' AND NOT EXISTS (SELECT 1 FROM draft_invoices i JOIN payment_receipts r ON r.w=i.w AND r.invoiceId=i.id WHERE i.w=q.w AND i.quoteId=q.id" +
        (period ? " AND r.receivedAt<DATE_ADD(?,INTERVAL 1 DAY)" : "") +
        ")" +
        within(period, "q.signedAt"),
      period ? [period.periodEnd, ...param] : [],
    ),
  ]);

  const missingData: string[] = [];
  const missingUtm = Number(missingUtmRow?.n || 0);
  const missingSla = Number(missingSlaRow?.n || 0);
  const signedDeals = Number(dealAgg?.n || 0);
  const receiptsCount = Number(rcptAgg?.n || 0);

  if (
    includeFinancials &&
    [dealAgg, invAgg, rcptAgg].some((x) => Number(x?.currencies) > 1)
  )
    missingData.push("Mixed currencies. Combined values are withheld.");
  if (missingUtm > 0)
    missingData.push(
      `${missingUtm} enquir${missingUtm === 1 ? "y" : "ies"} missing UTM source tag`,
    );
  if (missingSla > 0)
    missingData.push(
      `${missingSla} enquir${missingSla === 1 ? "y" : "ies"} missing response SLA deadline`,
    );
  if (Number(unpaidRow?.n) > 0)
    missingData.push(
      `${Number(unpaidRow?.n)} signed deal(s) without recorded payment receipt yet`,
    );

  return {
    ...period,
    timeZone: "UTC",
    attributionRule,
    financialDetailsRedacted: !includeFinancials,
    totals: {
      sourceEvents: Number(evRow?.n || 0),
      uniqueEnquiries: Number(enqAgg?.total || 0),
      assignedEnquiries: Number(enqAgg?.assigned || 0),
      fallbackQueue: Number(enqAgg?.fallback || 0),
      acceptedLeads: Number(enqAgg?.accepted || 0) + Number(leadAgg?.n || 0),
      avgResponseTargetMinutes:
        enqAgg?.avgSlaMin !== null && enqAgg?.avgSlaMin !== undefined
          ? Math.round(Number(enqAgg.avgSlaMin))
          : null,
      meetings: Number(mtgRow?.n || 0),
      signedDeals,
      signedCurrency:
        includeFinancials && dealAgg?.currencies === 1
          ? dealAgg.currency
          : null,
      signedValue:
        includeFinancials && Number(dealAgg?.currencies) <= 1
          ? Number(dealAgg?.total || 0)
          : null,
      invoicesCount: Number(invAgg?.n || 0),
      invoiceCurrency:
        includeFinancials && invAgg?.currencies === 1 ? invAgg.currency : null,
      invoicesTotal:
        includeFinancials && Number(invAgg?.currencies) <= 1
          ? Number(invAgg?.total || 0)
          : null,
      receiptsCount,
      receiptCurrency:
        includeFinancials && rcptAgg?.currencies === 1
          ? rcptAgg.currency
          : null,
      receiptsTotal:
        includeFinancials && Number(rcptAgg?.currencies) <= 1
          ? Number(rcptAgg?.total || 0)
          : null,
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
    buildAttributionSummary(s, rule, includeFinancials, periodOf(req.query)),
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
    await workspaceLock(db, req.user.w);
    const existing = await s.first(
      "SELECT id,status FROM report_snapshots WHERE w=? AND periodStart=? AND periodEnd=? AND attributionRule=? AND revision=2",
      [parsed.periodStart, parsed.periodEnd, parsed.attributionRule],
    );
    if (existing) {
      return { duplicate: true, id: existing.id, status: existing.status };
    }
    const summary = await buildAttributionSummary(
      s,
      parsed.attributionRule,
      true,
      periodOf(parsed),
    );
    const snapId = await s.add("report_snapshots", {
      revision: 2,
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
  check(row.revision === 2, "Legacy report requires regeneration", 409);
  const summary = JSON.parse(row.summaryJson || "{}");
  if (!includeFinancials && summary.totals) {
    summary.financialDetailsRedacted = true;
    summary.totals.signedCurrency =
      summary.totals.invoiceCurrency =
      summary.totals.receiptCurrency =
        null;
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
    check(
      row.revision === 2 && row.status === "frozen",
      "Snapshot already approved",
      409,
    );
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
  const period = periodOf(req.query);
  const [summary, snapshots, receipts] = await Promise.all([
    buildAttributionSummary(s, "first_touch", true, period),
    s.list(
      "SELECT * FROM report_snapshots WHERE w=? AND revision=2" +
        (period ? " AND periodStart>=? AND periodEnd<=?" : "") +
        " ORDER BY created DESC",
      dates(period),
    ),
    s.list(
      "SELECT * FROM payment_receipts WHERE w=?" +
        within(period, "receivedAt") +
        " ORDER BY receivedAt DESC",
      dates(period),
    ),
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
    await workspaceLock(db, req.user.w);
    const invoice = await s.get("draft_invoices", invoiceId, true);
    const cents = (value: string | number) =>
      BigInt(String(value).split(".")[0]) * 100n +
      BigInt((String(value).split(".")[1] || "").padEnd(2, "0"));
    const amount = cents(parsed.amount);
    const existing = await s.first(
      "SELECT id,invoiceId,amount,currency,receivedAt FROM payment_receipts WHERE w=? AND receiptKey=?",
      [parsed.receiptKey],
    );
    if (existing) {
      check(
        existing.invoiceId === invoiceId &&
          cents(existing.amount) === amount &&
          existing.currency === parsed.currency &&
          +existing.receivedAt === Date.parse(parsed.receivedAt),
        "Receipt key previously used with different details",
        409,
      );
      return { duplicate: true, id: existing.id };
    }
    check(
      invoice.billingApprovedBy &&
        ["approved_for_billing", "partially_paid"].includes(invoice.status),
      "Approve billing before recording a payment",
      409,
    );
    check(
      invoice.currency === parsed.currency,
      "Invoice currency mismatch",
      422,
    );
    const prior = await s.first(
      "SELECT COALESCE(SUM(amount),0) paid FROM payment_receipts WHERE w=? AND invoiceId=?",
      [invoiceId],
    );
    const total = cents(prior!.paid) + amount;
    check(
      total <= cents(invoice.amount),
      "Payment exceeds outstanding balance",
      409,
    );
    const status = total === cents(invoice.amount) ? "paid" : "partially_paid";
    const receiptId = await s.add("payment_receipts", {
      invoiceId,
      receiptKey: parsed.receiptKey,
      amount: parsed.amount,
      currency: parsed.currency,
      receivedAt: new Date(parsed.receivedAt),
    });
    await s.update("draft_invoices", invoiceId, { status });
    await s.audit("receipts.record", receiptId, req.user.id);
    return { duplicate: false, id: receiptId, status };
  });
  res.json(out);
});
