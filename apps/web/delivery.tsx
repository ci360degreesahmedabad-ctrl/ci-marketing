import { useQuery } from "@tanstack/react-query";
import { Briefcase, CheckCircle2, FileText, Receipt } from "lucide-react";
import { api, type Page, type Row } from "./core";
import { Metrics } from "./sales";

export function Delivery({
  save,
  owner,
}: Page & { can: boolean; owner: boolean }) {
  const query = useQuery({
    queryKey: ["delivery"],
    queryFn: () => api("delivery"),
  });
  if (query.isPending) return <p className="waiting">Loading delivery…</p>;
  if (query.error)
    return (
      <div role="alert" className="error">
        {(query.error as Error).message}{" "}
        <button type="button" onClick={() => query.refetch()}>
          Retry
        </button>
      </div>
    );

  const box = query.data || {
    quotes: [],
    projects: [],
    kickoffs: [],
    invoices: [],
  };
  const quotes: Row[] = box.quotes || [];
  const projects: Row[] = box.projects || [];
  const kickoffs: Row[] = box.kickoffs || [];
  const invoices: Row[] = box.invoices || [];

  return (
    <>
      <Metrics
        items={[
          ["Quote versions", quotes.length],
          ["Active projects", projects.length],
          ["Kickoffs", kickoffs.length],
          ["Draft invoices", invoices.filter((i) => i.status === "draft").length],
        ]}
      />

      <div className="split">
        <section>
          <h2>
            <FileText /> Quotes &amp; discount authority
          </h2>
          {!quotes.length ? (
            <p className="muted">
              No quotes yet. Create versioned quotes via{" "}
              <code>POST /api/v1/quotes</code>; discounts above 10% require
              owner approval before acceptance.
            </p>
          ) : (
            <ul>
              {quotes.map((q) => (
                <li key={q.id} className="line">
                  <span>
                    <strong>
                      {q.quoteNumber} v{q.versionNo}
                    </strong>{" "}
                    · {q.companyName} ({q.serviceLine}) · {q.currency}{" "}
                    {Number(q.total).toLocaleString()} ({q.discountPct}% off) ·{" "}
                    <span className="pill">{q.status}</span>
                  </span>
                  {owner && q.status === "pending_discount_approval" && (
                    <button
                      type="button"
                      className="primary"
                      onClick={() =>
                        save(`quotes/${q.id}/approve-discount`, {})
                      }
                    >
                      Approve discount
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <h2>
            <Briefcase /> Projects &amp; approval controls
          </h2>
          {!projects.length ? (
            <p className="muted">
              No projects handed off yet. Accepting an approved quote creates
              one project, one kickoff and one draft invoice idempotently.
            </p>
          ) : (
            <ul>
              {projects.map((p) => (
                <li key={p.id} className="line">
                  <span>
                    <strong>{p.title}</strong> ·{" "}
                    <span className="pill">{p.status}</span> · Publish:{" "}
                    {p.publishApproved ? "Approved" : "Pending"} · Spend:{" "}
                    {p.spendApproved ? "Approved" : "Pending"}
                  </span>
                  {owner && (!p.publishApproved || !p.spendApproved) && (
                    <button
                      type="button"
                      onClick={() =>
                        save(`projects/${p.id}/approve-controls`, {
                          publishApproved: true,
                          spendApproved: true,
                        })
                      }
                    >
                      <CheckCircle2 />
                      Approve publish &amp; spend
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section>
        <h2>
          <Receipt /> Draft invoices &amp; billing approval
        </h2>
        {!invoices.length ? (
          <p className="muted">
            No draft invoices yet. Billing remains approval-controlled by
            workspace owners.
          </p>
        ) : (
          <ul>
            {invoices.map((inv) => (
              <li key={inv.id} className="line">
                <span>
                  <strong>{inv.companyName}</strong> · {inv.currency}{" "}
                  {Number(inv.amount).toLocaleString()} ·{" "}
                  <span className="pill">{inv.status}</span>
                </span>
                {owner && inv.status === "draft" && (
                  <button
                    type="button"
                    className="primary"
                    onClick={() =>
                      save(`invoices/${inv.id}/approve-billing`, {})
                    }
                  >
                    Approve billing
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
