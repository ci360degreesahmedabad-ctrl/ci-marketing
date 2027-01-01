-- Keep previous reports for audit, but require fresh period-filtered snapshots.
ALTER TABLE report_snapshots ADD COLUMN revision TINYINT NOT NULL DEFAULT 1,
  ADD UNIQUE KEY snapshot_revision (w,periodStart,periodEnd,attributionRule,revision);
ALTER TABLE report_snapshots DROP INDEX w;
UPDATE report_snapshots SET status='requires_regeneration' WHERE revision=1;
-- Preserve every receipt. Flag inconsistent historical records for finance.
UPDATE draft_invoices i LEFT JOIN (
 SELECT w,invoiceId,SUM(amount) paid,MIN(currency) lo,MAX(currency) hi FROM payment_receipts GROUP BY w,invoiceId
) r ON i.w=r.w AND i.id=r.invoiceId
 SET i.status=CASE WHEN i.billingApprovedBy IS NULL OR r.paid IS NULL OR r.paid>i.amount
 OR i.currency<>r.lo OR i.currency<>r.hi THEN 'needs_review'
 WHEN r.paid<i.amount THEN 'partially_paid' ELSE 'paid' END,
 i.version=i.version+1 WHERE i.status='paid';
ALTER TABLE connector_accounts MODIFY lastCursor TEXT NULL,
 ADD COLUMN nextSyncAt DATETIME(3) NULL,
 ADD COLUMN syncLease CHAR(36) NULL,
 ADD COLUMN syncErrors INT NOT NULL DEFAULT 0;
ALTER TABLE consent_history MODIFY source VARCHAR(180) NOT NULL,
 ADD COLUMN decisionNo BIGINT UNSIGNED NOT NULL AUTO_INCREMENT UNIQUE;
