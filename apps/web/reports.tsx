import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, BarChart3, CheckCircle2, Lock } from "lucide-react";
import { api, type Page, type Row } from "./core";
import { Metrics } from "./sales";

export function Reports({
  save,
  owner,
  can,
}: Page & { can: boolean; owner: boolean }) {
  const [period, setPeriod] = useState("");
  const query = useQuery({
    queryKey: ["reports", period],
    queryFn: () => api("reports/attribution" + (period ? "?" + period : "")),
  });
  if (query.isPending) return <p className="waiting">Loading reports…</p>;
  if (query.error)
    return (
      <div role="alert" className="error">
        {(query.error as Error).message}{" "}
        <button type="button" onClick={() => query.refetch()}>
          Retry
        </button>
        <button onClick={() => setPeriod("")}>All dates</button>
      </div>
    );

  const r = query.data || {};
  const totals: Row = r.totals || {};
  const bySource: Row[] = r.bySource || [];
  const missingData: string[] = r.missingData || [];
  const snapshots: Row[] = r.snapshots || [];

  return (
    <>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const periodStart = String(data.get("from")),
            periodEnd = String(data.get("to"));
          if (periodStart > periodEnd) {
            alert("End date must follow start date");
            return;
          }
          setPeriod(new URLSearchParams({ periodStart, periodEnd }).toString());
        }}
      >
        <label>
          From (UTC)
          <input
            type="date"
            name="from"
            required
            defaultValue={new URLSearchParams(period).get("periodStart") || ""}
          />
        </label>
        <label>
          Through (UTC)
          <input
            type="date"
            name="to"
            required
            defaultValue={new URLSearchParams(period).get("periodEnd") || ""}
          />
        </label>
        <button>Apply dates</button>
        <button type="reset" onClick={() => setPeriod("")}>
          All dates
        </button>
        {can && period && (
          <button
            type="button"
            onClick={() =>
              save(
                "reports/snapshots",
                Object.fromEntries(new URLSearchParams(period)),
              )
            }
          >
            Freeze applied period
          </button>
        )}
      </form>
      <p>
        {period
          ? r.periodStart + " through " + r.periodEnd + " UTC"
          : "All dates"}
      </p>
      <Metrics
        items={[
          ["Source events", totals.sourceEvents ?? 0],
          ["Unique enquiries", totals.uniqueEnquiries ?? 0],
          ["Meetings", totals.meetings ?? 0],
          ["Signed deals", totals.signedDeals ?? 0],
        ]}
      />

      <div className="split">
        <section>
          <h2>
            <BarChart3 /> Attribution breakdown (
            {r.attributionRule || "first_touch"})
          </h2>
          <p>
            <small>
              Assigned: {totals.assignedEnquiries ?? 0} · Fallback queue:{" "}
              {totals.fallbackQueue ?? 0} · Accepted leads:{" "}
              {totals.acceptedLeads ?? 0}
              {totals.avgResponseTargetMinutes !== null &&
              totals.avgResponseTargetMinutes !== undefined
                ? ` · Avg SLA target: ${totals.avgResponseTargetMinutes}m`
                : ""}
            </small>
          </p>
          {r.financialDetailsRedacted ? (
            <p className="muted">
              <Lock /> Financial totals (signed value, invoices, receipts) are
              restricted to workspace editors and owners.
            </p>
          ) : (
            <p>
              <small>
                Invoices: {totals.invoicesCount ?? 0} (
                {totals.invoicesTotal === null
                  ? "several currencies"
                  : (totals.invoiceCurrency || "") +
                    " " +
                    Number(totals.invoicesTotal).toLocaleString()}
                ) · Receipts: {totals.receiptsCount ?? 0} (
                {totals.receiptsTotal === null
                  ? "several currencies"
                  : (totals.receiptCurrency || "") +
                    " " +
                    Number(totals.receiptsTotal).toLocaleString()}
                )
              </small>
            </p>
          )}
          {!bySource.length ? (
            <p className="muted">No attributed source events yet.</p>
          ) : (
            <ul>
              {bySource.map((s, idx) => (
                <li key={idx} className="line">
                  <span>
                    <strong>{s.connector}</strong> · {s.source}
                  </span>
                  <span>
                    {s.enquiries} enquiries ({s.assigned} assigned)
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <h2>
            <AlertTriangle /> Missing data &amp; frozen snapshots
          </h2>
          {missingData.length > 0 ? (
            <ul>
              {missingData.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          ) : (
            <p className="muted">No missing attribution or SLA data flagged.</p>
          )}
          <h3>Frozen reporting periods</h3>
          {!snapshots.length ? (
            <p className="muted">
              No frozen snapshots yet. Freeze a period via{" "}
              <code>POST /api/v1/reports/snapshots</code> and require owner
              approval before sharing.
            </p>
          ) : (
            <ul>
              {snapshots.map((sn) => (
                <li key={sn.id} className="line">
                  <span>
                    <strong>
                      {sn.periodStart} → {sn.periodEnd}
                    </strong>{" "}
                    ({sn.attributionRule}) ·{" "}
                    <span className="pill">{sn.status}</span>
                  </span>
                  {owner && sn.status === "frozen" && (
                    <button
                      type="button"
                      className="primary"
                      onClick={() =>
                        save(`reports/snapshots/${sn.id}/approve`, {})
                      }
                    >
                      <CheckCircle2 />
                      Approve share
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
