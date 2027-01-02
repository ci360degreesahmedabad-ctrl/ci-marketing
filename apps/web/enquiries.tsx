import { CompanyResearch } from "./discovery";
import { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  Clock,
  History,
  Inbox,
  KeyRound,
  Plus,
  ShieldCheck,
  ShieldOff,
} from "lucide-react";
import { api, Field, Form, type Page, type Row } from "./core";
import { channelCatalog } from "../../packages/shared/index";
import { Metrics } from "./sales";

function formatAge(iso: string) {
  const diffMs = Math.max(0, Date.now() - Date.parse(iso));
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function permissionLabel(status: string) {
  if (status === "marketing_allowed") return "Marketing opted in";
  if (status === "withdrawn") return "Withdrawn";
  if (status === "suppressed") return "Suppressed / declined";
  return "Reply only";
}

export function Enquiries({
  data,
  save,
  can,
  owner,
}: Page & { can: boolean; owner: boolean }) {
  const params = new URLSearchParams(window.location.search);
  const [selectedId, setSelectedId] = useState<string>(params.get("id") || "");
  const [copied, setCopied] = useState("");
  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label + " copied.");
    } catch {
      setCopied("Select and copy the displayed value manually.");
    }
  }
  const [confirmWithdrawId, setConfirmWithdrawId] = useState<string>("");
  const [createdToken, setCreatedToken] = useState<{
    formId: string;
    token: string;
  } | null>(null);

  const query = useQuery({
    queryKey: ["enquiries", data.user.w],
    refetchInterval: 10000,
    queryFn: () => api("enquiries"),
  });
  const setup = params.get("view") === "bindings";
  useEffect(() => {
    if (setup && query.data)
      document.getElementById("bindings")?.scrollIntoView({ block: "start" });
  }, [setup, query.isPending]);
  if (query.isPending) return <p className="waiting">Loading enquiries…</p>;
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
    items: [],
    outbox: [],
    history: [],
    quarantine: [],
    bindings: [],
    routingRule: null,
    escalations: [],
    consentHistory: [],
  };
  const items: Row[] = box.items || [];
  const history: Row[] = box.history || [];
  const outbox: Row[] = box.outbox || [];
  const quarantine: Row[] = box.quarantine || [];
  const bindings: Row[] = box.bindings || [];
  const routingRule: Row = box.routingRule || {
    zone: data.user.zone || "UTC",
    workStart: "09:00",
    workEnd: "18:00",
    workDays: "1,2,3,4,5",
    slaMinutes: 60,
    repCapacity: 5,
    fallbackQueueName: "Unassigned Fallback Queue",
  };
  const escalations: Row[] = box.escalations || [];
  const consentHistory: Row[] = box.consentHistory || [];
  const connectors: Row[] = box.connectors || [];
  const formMaps: Row[] = box.formMaps || [];

  const assignedCount = items.filter(
    (e) => e.queueStatus === "assigned",
  ).length;
  const fallbackCount = items.filter(
    (e) => e.queueStatus === "fallback_queue",
  ).length;
  const declinedCount = items.filter((e) => e.status === "declined").length;
  const selected = items.find((e) => e.id === selectedId) || items[0] || null;
  const selectedHistory = selected
    ? history.filter((h) => h.enquiryId === selected.id)
    : [];
  const selectedOutbox = selected
    ? outbox.filter((o) => o.enquiryId === selected.id)
    : [];
  const selectedConsent = selected
    ? consentHistory.filter((c) => c.enquiryId === selected.id)
    : [];

  return (
    <>
      <Metrics
        items={[
          ["Total enquiries", items.length],
          ["Fallback (unowned)", fallbackCount],
          ["Declined", declinedCount],
          ["SLA escalations", escalations.length],
        ]}
      />

      <div className="split">
        <section>
          <div className="line">
            <h2>
              <Inbox /> Incoming enquiries ({assignedCount} assigned)
            </h2>
            {can && (
              <button
                type="button"
                onClick={() => save("enquiries/escalate", {})}
              >
                <Clock />
                Check overdue SLAs
              </button>
            )}
          </div>
          {!items.length ? (
            <p className="muted">
              No enquiries captured yet. Bind a website form below and submit an
              authenticated first-party event to <code>POST /intake/forms</code>
              .
            </p>
          ) : (
            <div className="table">
              <table>
                <thead>
                  <tr>
                    <th>Source</th>
                    <th>Service &amp; contact</th>
                    <th>Owner</th>
                    <th>Age</th>
                    <th>Permission</th>
                    <th>Next action</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((e) => (
                    <tr key={e.id}>
                      <td>
                        <strong>{e.formId}</strong>
                        <br />
                        <small>{e.connector}</small>
                      </td>
                      <td>
                        <strong>{e.service}</strong>
                        {e.qualificationScore !== null &&
                          e.qualificationScore !== undefined && (
                            <>
                              {" "}
                              <span className="pill">
                                Score {e.qualificationScore}/100
                              </span>
                            </>
                          )}
                        <br />
                        <small>{e.contactEmail || e.contactPhone || "—"}</small>
                        {e.linkedContact && (
                          <div>
                            <small>Linked: {e.linkedContact}</small>
                          </div>
                        )}
                      </td>
                      <td>
                        {e.owner ? (
                          e.owner
                        ) : (
                          <em>
                            {e.queueStatus === "withdrawn"
                              ? "Withdrawn"
                              : "Fallback queue"}
                          </em>
                        )}
                      </td>
                      <td title={String(e.occurredAt || e.created)}>
                        {formatAge(String(e.occurredAt || e.created))}
                      </td>
                      <td>
                        <span className="pill">
                          {permissionLabel(e.permissionStatus)}
                        </span>
                      </td>
                      <td>{e.nextAction}</td>
                      <td>
                        <div className="row">
                          <button
                            type="button"
                            onClick={() => setSelectedId(e.id)}
                          >
                            <History />
                            History
                          </button>
                          {can && e.status !== "withdrawn" && (
                            <>
                              {confirmWithdrawId === e.id ? (
                                <>
                                  <button
                                    type="button"
                                    className="primary"
                                    onClick={() => {
                                      setConfirmWithdrawId("");
                                      save(`enquiries/${e.id}/withdraw`, {
                                        version: e.version,
                                      });
                                    }}
                                  >
                                    Confirm withdraw
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmWithdrawId("")}
                                  >
                                    Cancel
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmWithdrawId(e.id)}
                                >
                                  <ShieldOff />
                                  Withdraw
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section>
          <h2>
            <History /> Enquiry history &amp; consent
          </h2>
          {!selected ? (
            <p className="muted">
              Select an enquiry to inspect its consent evidence, outbox status
              and timeline.
            </p>
          ) : (
            <div>
              <p>
                <strong>{selected.service}</strong> ·{" "}
                <code>{selected.formId}</code> ·{" "}
                {permissionLabel(selected.permissionStatus)}
              </p>
              <p>
                <small>
                  Purpose: {selected.purpose} · Marketing opt-in:{" "}
                  {selected.marketingOptIn ? "Yes" : "No (reply only)"} ·
                  Outbox:{" "}
                  {selectedOutbox
                    .map((o) => `${o.kind}:${o.status}`)
                    .join(", ") || "none"}
                  {selected.responseDueAt
                    ? ` · SLA due: ${String(selected.responseDueAt)}`
                    : ""}
                  {selected.escalatedAt ? " · OVERDUE ESCALATED" : ""}
                </small>
              </p>
              <CompanyResearch
                key={selected.id}
                item={selected}
                can={can}
                save={save}
              />
              {selectedConsent.length > 0 && (
                <p>
                  <small>
                    Consent ledger:{" "}
                    {selectedConsent
                      .map((c) => `${c.channel}/${c.purpose}: ${c.status}`)
                      .join(" · ")}
                  </small>
                </p>
              )}
              <ul>
                {selectedHistory.map((h) => (
                  <li key={h.id}>
                    <strong>{h.eventType}</strong> — {h.detail}{" "}
                    <small>({formatAge(String(h.created))})</small>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </div>

      {quarantine.length > 0 && (
        <section>
          <h2>
            <AlertTriangle /> Quarantined conflicting payloads
          </h2>
          <ul>
            {quarantine.map((q) => (
              <li key={q.id}>
                <strong>{q.formId}</strong> ({q.connector}) — {q.reason}{" "}
                <small>({formatAge(String(q.created))})</small>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="split" id="bindings">
        <section>
          <h2>
            <KeyRound /> Form bindings
          </h2>
          <p>
            Send a JSON POST from your website server to{" "}
            <code>{window.location.origin}/intake/forms</code>. Keep the bearer
            token on the server. Include the visitor’s company website for
            automatic research.
          </p>
          <button
            type="button"
            onClick={() =>
              copy(window.location.origin + "/intake/forms", "Endpoint")
            }
          >
            Copy endpoint
          </button>
          {copied && <p role="status">{copied}</p>}
          <details>
            <summary>Example website submission</summary>
            <pre className="lead-example">
              {JSON.stringify(
                {
                  formId:
                    createdToken?.formId ||
                    bindings.find((b) => b.active)?.formId ||
                    "agency-quote",
                  eventId: "unique-submission-id",
                  occurredAt: new Date().toISOString(),
                  contact: {
                    name: "Mira Shah",
                    company: "Westport Demo",
                    email: "sales@westportdemo.example",
                    website: "https://westportdemo.example",
                  },
                  service: "Website redesign",
                  purpose: "respond_to_quote",
                  marketingOptIn: false,
                },
                null,
                2,
              )}
            </pre>
            <p>
              Set Authorization to Bearer followed by the token. Use a fresh
              timestamp and keep the same event ID when retrying a submission.
            </p>
          </details>
          {!bindings.length ? (
            <p className="muted">
              No first-party form bindings configured for this workspace yet.
            </p>
          ) : (
            <ul>
              {bindings.map((b) => (
                <li key={b.id} className="line">
                  <span>
                    <strong>{b.label}</strong> (<code>{b.formId}</code>) ·{" "}
                    {b.active ? "Active" : "Revoked"}
                  </span>
                  {owner && b.active && (
                    <button
                      type="button"
                      onClick={() => save(`intake-bindings/${b.id}/revoke`, {})}
                    >
                      Revoke
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {createdToken && (
            <div role="status" className="note">
              <p>
                <ShieldCheck /> One-time bearer token for{" "}
                <code>{createdToken.formId}</code> (copy now; it is not stored
                in plain text):
              </p>
              <code>{createdToken.token}</code>
              <button
                type="button"
                onClick={() => copy(createdToken.token, "Token")}
              >
                Copy token
              </button>
            </div>
          )}
        </section>

        <section>
          <h2>
            <Plus /> Bind first-party form
          </h2>
          {!owner ? (
            <p className="muted">
              Only workspace owners can create or revoke form intake bindings.
            </p>
          ) : (
            <Form
              onSave={(b) =>
                save("intake-bindings", b, "POST", (out) => {
                  if (out.token)
                    setCreatedToken({
                      formId: String(out.formId),
                      token: String(out.token),
                    });
                })
              }
            >
              <Field k="formId" label="Form ID (e.g. agency-quote)" value="" />
              <Field k="label" label="Display label" value="" />
              <Field
                k="defaultRepId"
                label="Default representative (optional)"
                options={[
                  { id: "", name: "First available rep / fallback queue" },
                  ...data.reps,
                ]}
                value=""
              />
              <button className="primary">Create form binding</button>
            </Form>
          )}
        </section>
      </div>

      <section>
        <h2>
          <Clock /> Routing &amp; SLA rules
        </h2>
        <Form
          key={
            routingRule.zone +
            routingRule.workStart +
            routingRule.workEnd +
            routingRule.slaMinutes +
            routingRule.repCapacity
          }
          onSave={(b) => save("routing-rules", b)}
        >
          <fieldset disabled={!owner}>
            <div className="pair">
              <Field k="zone" label="Time zone" value={routingRule.zone} />
              <Field
                k="workDays"
                label="Working days (1=Mon..7=Sun)"
                value={routingRule.workDays}
              />
            </div>
            <div className="pair">
              <Field
                k="workStart"
                label="Business hours start (HH:MM)"
                value={routingRule.workStart}
              />
              <Field
                k="workEnd"
                label="Business hours end (HH:MM)"
                value={routingRule.workEnd}
              />
            </div>
            <div className="pair">
              <Field
                k="slaMinutes"
                label="Response SLA (business minutes)"
                type="number"
                value={routingRule.slaMinutes}
              />
              <Field
                k="repCapacity"
                label="Max open enquiries per rep"
                type="number"
                value={routingRule.repCapacity}
              />
            </div>
            <Field
              k="fallbackQueueName"
              label="Fallback queue label"
              value={routingRule.fallbackQueueName}
            />
            {owner && <button className="primary">Save routing rules</button>}
          </fieldset>
        </Form>
      </section>

      <section>
        <h2>
          <KeyRound /> Lead connectors &amp; health
        </h2>
        {!connectors.length ? (
          <p className="muted">
            No Google Ads, Meta Lead Ads or tagged website connectors configured
            yet. Use <code>POST /api/v1/connectors</code> and{" "}
            <code>POST /api/v1/connectors/forms</code> to connect and map forms.
          </p>
        ) : (
          <ul>
            {connectors.map((c) => (
              <li key={c.id} className="line">
                <span>
                  <strong>{c.label}</strong> (<code>{c.connector}</code>) ·{" "}
                  <span className="pill">{c.status}</span> · {c.healthMessage}
                  {c.lastCursor ? ` · Cursor: ${c.lastCursor}` : ""}
                </span>
                {owner && c.status === "active" && (
                  <button
                    type="button"
                    onClick={() =>
                      save(`connectors/${c.id}/pause`, {
                        status: "paused_manual",
                      })
                    }
                  >
                    Pause
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {formMaps.length > 0 && (
          <p>
            <small>
              Mapped forms:{" "}
              {formMaps
                .map(
                  (m) => `${m.connector}:${m.externalFormId} -> ${m.service}`,
                )
                .join(" · ")}
            </small>
          </p>
        )}
        <h3>Eligible channel availability</h3>
        <ul>
          {channelCatalog.map((ch) => (
            <li key={ch.id} className="line">
              <span>
                <strong>{ch.name}</strong> ·{" "}
                <span className="pill">
                  {ch.availability === "unavailable"
                    ? "Unavailable"
                    : "Fixture verified"}
                </span>{" "}
                · <small>{ch.requiredPermission}</small>
              </span>
              <small>Fallback: {ch.manualFallback}</small>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
