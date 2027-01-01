import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  CalendarClock,
  ListChecks,
  History,
  Plus,
  Search,
  FileSearch,
  Sparkles,
  Building2,
  Mail,
  Linkedin,
  MessageCircle,
} from "lucide-react";
import { api, Field, Form, useDetail, Waiting, type Page, type Row } from "./core";
import { Metrics } from "./sales";
export function Leads({ view, data, go, open, save }: Page & { view: string }) {
  const r = data.rules,
    owner = data.user.role === "owner",
    list = data.leads.filter((c) => c.status === "review");
  const tabs = [
    ["", "Daily search", CalendarClock],
    ["review", "Review leads", ListChecks],
    ["history", "Run history", History],
  ] as const;
  return (
    <>
      <div className="row tabs">
        {tabs.map(([key, label, Icon]) => (
          <button
            key={key}
            className={view === key ? "primary" : ""}
            onClick={() => go("leads?view=" + key)}
          >
            <Icon />
            {label}
          </button>
        ))}
      </div>
      {!view && (
        <div className="split ai">
          <section>
            <Form
              key={r.version}
              onSave={(b) =>
                save("search-rules", {
                  ...b,
                  sources: b.sources.split(/\s+/).filter(Boolean),
                  autoAdd: b.autoAdd === "auto",
                  enabled: b.enabled === "Enabled",
                  version: r.version,
                })
              }
            >
              <fieldset disabled={!owner}>
                <h2>
                  <Sparkles /> Instructions for Claude
                </h2>
                <Field
                  k="brief"
                  label="Which companies should we look for?"
                  type="area"
                  rows={6}
                  value={r.brief}
                />
                <Field
                  k="sources"
                  label="Approved public sources · one HTTPS page per line"
                  type="area"
                  value={r.sources.join("\n")}
                />
                <Field
                  k="autoAdd"
                  label="CRM entry"
                  options={[
                    { id: "review", name: "Review first" },
                    { id: "auto", name: "Auto-add qualified companies" },
                  ]}
                  value={r.autoAdd ? "auto" : "review"}
                />
                <div className="pair">
                  <Field
                    k="threshold"
                    label="Minimum score"
                    value={r.threshold ?? 85}
                    type="number"
                  />
                  <Field
                    label="Time zone"
                    k="zone"
                    value={r.zone || data.user.zone}
                  />
                  <Field
                    label="Daily start"
                    k="startAt"
                    type="time"
                    value={r.startAt || "09:00"}
                  />
                  <Field
                    k="enabled"
                    label="Schedule"
                    options={["Paused", "Enabled"]}
                    value={r.enabled ? "Enabled" : "Paused"}
                  />
                </div>
                {owner && <button className="primary">Save search</button>}
              </fieldset>
            </Form>
          </section>
          <div>
            <section>
              <h2>How it works</h2>
              {(
                [
                  [
                    "n8n schedule",
                    "Checks every 15 minutes for a due run.",
                    Search,
                  ],
                  [
                    "Read public pages",
                    "Collect text from approved sources.",
                    FileSearch,
                  ],
                  [
                    "Claude analysis",
                    "Score matches and extract evidence.",
                    Sparkles,
                  ],
                  [
                    "Your review",
                    "Review companies before adding to the CRM.",
                    Building2,
                  ],
                ] as const
              ).map(([title, desc, Icon]) => (
                <div key={title} className="explain">
                  <i>
                    <Icon />
                  </i>
                  <div>
                    <b>{title}</b>
                    <p>{desc}</p>
                  </div>
                </div>
              ))}
            </section>
            <section className="dark">
              <h2>Latest run</h2>
              <h1>{data.runs[0]?.found ?? 0} new leads</h1>
              <p>
                {data.runs[0]?.localDay || "No runs yet"} ·{" "}
                {data.runs[0]?.status}
              </p>
              <button
                className="primary"
                onClick={() => go("leads?view=review")}
              >
                Review leads →
              </button>
            </section>
          </div>
        </div>
      )}
      {view === "review" && (
        <>
          <Metrics
            items={[
              ["Awaiting review", list.length],
              ["Fit score ≥ 85", list.filter((l) => l.score >= 85).length],
              [
                "Added to pipeline",
                data.leads.filter((l) => l.companyId).length,
              ],
              [
                "Duplicates skipped",
                data.runs.reduce((a, b) => a + b.duplicates, 0),
              ],
            ]}
          />
          <section>
            <h2>Lead inbox</h2>
            <p>Review each match and its public evidence.</p>
            {list.map((l) => (
              <div className="line rule" key={l.id}>
                <div>
                  <button
                    className="link"
                    onClick={() => open("Profile", { ...l, table: "leads" })}
                  >
                    <em>Fit {l.score}</em>
                    {l.name}
                  </button>
                  {Boolean(l.identityConflict) && (
                    <em>Competing identity · Review required</em>
                  )}
                  <p>{l.reason}</p>
                  <small>
                    {l.domain}
                    {l.sourceUrl ? ` · ${l.sourceUrl}` : ""}
                    {l.observedAt ? ` · ${String(l.observedAt)}` : ""}
                  </small>
                </div>
                {owner && (
                  <div className="row">
                    <button
                      onClick={() =>
                        save("leads/" + l.id + "/dismiss", {
                          version: l.version,
                        })
                      }
                    >
                      Dismiss
                    </button>
                    <button
                      className="primary"
                      onClick={() =>
                        save("leads/" + l.id + "/promote", {
                          version: l.version,
                        })
                      }
                    >
                      <Plus /> Add company
                    </button>
                  </div>
                )}
              </div>
            ))}
            {!list.length && <p>All caught up</p>}
          </section>
        </>
      )}
      {view === "history" && (
        <section>
          <h2>Daily runs</h2>
          <div className="run labels">
            {[
              "Local day",
              "Pages read",
              "New leads",
              "Duplicates",
              "Approvals",
              "Imports",
              "Result",
            ].map((k) => (
              <small key={k}>{k}</small>
            ))}
          </div>
          {data.runs.map((r) => (
            <div className="run" key={r.id}>
              <b>{r.localDay}</b>
              {["pages", "found", "duplicates", "approved", "imported"].map(
                (k) => (
                  <span data-label={k} key={k}>
                    {r[k]}
                  </span>
                ),
              )}
              <span>
                <em>{r.status}</em>
                {r.error}
              </span>
            </div>
          ))}
          {!data.runs.length && <p>No searches yet</p>}
        </section>
      )}
    </>
  );
}
export function Outreach({ data, open }: Page) {
  const list = data.campaigns;
  const appointments = useQuery({
    queryKey: ["appointments"],
    queryFn: () => api("appointments"),
  });
  return (
    <>
      <Metrics
        items={[
          ["Decision makers", new Set(list.map((c) => c.contactId)).size],
          ["Draft sequences", list.filter((c) => c.status === "draft").length],
          ["Scheduled", list.filter((c) => c.status === "scheduled").length],
          ["Messages sent", list.reduce((a, b) => a + b.sent, 0)],
        ]}
      />
      <section>
        <h2>Active sequences</h2>
        <p>
          Review each channel separately. Start a new sequence from a company’s
          decision makers.
        </p>
        <div className="campaign labels">
          {[
            "Decision maker",
            "Company",
            "Channel",
            "Sent",
            "Next action",
            "Status",
          ].map((k) => (
            <small key={k}>{k}</small>
          ))}
        </div>
        {list.map((c) => {
          return (
            <button
              key={c.id}
              className="campaign"
              onClick={() =>
                open(
                  c.channel === "email"
                    ? "Email sequence"
                    : "LinkedIn sequence",
                  c,
                )
              }
            >
              <div>
                <b>{c.person}</b>
                <p>{c.personRole}</p>
              </div>
              <span>
                {data.companies.find((d) => d.id === c.companyId)?.name ||
                  "Archived"}
              </span>
              <span>
                {c.channel === "email" ? (
                  <Mail />
                ) : c.channel === "whatsapp" ? (
                  <MessageCircle />
                ) : (
                  <Linkedin />
                )}{" "}
                {c.channel}
              </span>
              <span>{c.sent} / 3</span>
              <span>
                {c.nextAt
                  ? new Date(c.nextAt).toLocaleString("en-GB", {
                      timeZone: data.user.zone,
                    })
                  : "—"}
              </span>
              <span>
                <em>{c.status}</em>
              </span>
            </button>
          );
        })}
      </section>
      <section>
        <h2>
          <CalendarClock /> Calendar appointments
        </h2>
        {appointments.isPending ? (
          <p className="waiting">Loading appointments…</p>
        ) : !appointments.data?.length ? (
          <p className="muted">
            No appointments scheduled yet. Book or reconcile meetings via{" "}
            <code>POST /api/v1/appointments</code>.
          </p>
        ) : (
          <ul>
            {appointments.data.map((a: Row) => (
              <li key={a.id} className="line">
                <span>
                  <strong>{a.title}</strong> · {a.person}
                  {a.companyName ? ` (${a.companyName})` : ""} ·{" "}
                  {new Date(a.scheduledAt).toLocaleString("en-GB", {
                    timeZone: a.zone || data.user.zone,
                  })}
                </span>
                <em>
                  {a.status}
                  {a.rescheduleCount > 0
                    ? ` (rescheduled ×${a.rescheduleCount})`
                    : ""}
                </em>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
export function Profile({ item: c, data, open, save }: Page & { item: Row }) {
  const candidate = c.table === "leads",
    key = candidate ? "candidateId" : "companyId";
  const by = "?" + key + "=" + c.id;
  const detail = useDetail({
    contacts: "contacts" + by,
    facts: "facts" + by,
    evidence: "evidence" + by,
  });
  const [contacts, set] = useState(!!c.showPeople);
  if (!detail.data) return <Waiting query={detail} />;
  const people = detail.data.contacts.filter((x) => x.name !== "[erased]"),
    facts = detail.data.facts,
    sources = detail.data.evidence;
  const evidence = (id: string) => {
    const ref = sources.find((e) => e.id === id);
    return ref ? (
      <details>
        <summary>Source excerpt</summary>
        <p>{ref.excerpt}</p>
        <a href={ref.url} target="_blank" rel="noreferrer">
          {ref.observedAt || ref.observed} · {ref.url}
        </a>
      </details>
    ) : null;
  };
  const turnover = facts.find((x) => x.field === "turnover"),
    owner = data.user.role === "owner";
  return (
    <>
      <div className="row tabs">
        <button
          className={!contacts ? "primary" : ""}
          onClick={() => set(false)}
        >
          Overview
        </button>
        <button className={contacts ? "primary" : ""} onClick={() => set(true)}>
          Decision makers ({people.length})
        </button>
      </div>
      {contacts ? (
        <>
          <div className="line">
            <h2>Leadership & buying team</h2>
            {!candidate && data.user.role !== "member" && (
              <button onClick={() => open("Add contact", { companyId: c.id })}>
                Add contact
              </button>
            )}
          </div>
          <div className="people">
            {people.map((p) => (
              <section key={p.id}>
                <div className="line">
                  <i>{p.name.slice(0, 2)}</i>
                  <em>{p.role}</em>
                </div>
                <h3>{p.name}</h3>
                <p>{p.designation}</p>
                <small>Business email</small>
                <p>{p.email || "Unavailable"}</p>
                <small>Office number</small>
                <p>{p.phone || "Unavailable"}</p>
                {p.linkedin ? (
                  <a href={p.linkedin} rel="noreferrer" target="_blank">
                    LinkedIn profile ↗
                  </a>
                ) : (
                  <p>LinkedIn unavailable</p>
                )}
                {evidence(p.evidenceId)}
                {(owner || (!candidate && data.user.role === "editor")) && (
                  <button onClick={() => open("Edit contact", p)}>
                    {p.verified ? "Edit" : "Review & verify"}
                  </button>
                )}
                {owner && !candidate && (
                  <>
                    <button
                      className="primary"
                      disabled={!p.verified}
                      onClick={() => open("Write with Claude", p)}
                    >
                      <Sparkles />
                      Write with Claude
                    </button>
                    <button onClick={() => open("Contact preferences", p)}>
                      Preferences
                    </button>
                  </>
                )}
              </section>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="pair">
            <section className="dark">
              <h3>Annual turnover</h3>
              <h2>
                {turnover
                  ? turnover.currency + " " + turnover.detail
                  : "Unavailable"}
              </h2>
              {turnover?.fiscalYear}
            </section>
            <section>
              <h3>Source evidence</h3>
              {turnover ? evidence(turnover.evidenceId) : "No verified report"}
            </section>
          </div>
          <p>Website · {c.domain || "Unavailable"}</p>
          <div className="facts">
            {[
              "legalName",
              "sector",
              "headquarters",
              "address",
              "founded",
              "employees",
              "ownership",
              "registration",
              "services",
              "markets",
              "email",
              "phone",
              "linkedin",
              "facebook",
              "instagram",
              "youtube",
            ].map((k) => {
              const list = facts.filter((f) => f.field === k);
              return (
                <div key={k}>
                  <small>{k}</small>
                  {list.length > 1 && <em>Review conflict</em>}
                  {list.length
                    ? list.map((f) => (
                        <div key={f.id}>
                          {f.detail}{" "}
                          <small>
                            ({f.confidence ?? 80}% confidence
                            {f.manualOverride ? " · Manual override" : ""})
                          </small>
                          {evidence(f.evidenceId)}
                        </div>
                      ))
                    : "Unavailable"}
                </div>
              );
            })}
          </div>
        </>
      )}
      <div className="row bottom">
        {candidate ? (
          owner &&
          c.status === "review" && (
            <button
              className="primary"
              onClick={() =>
                save("leads/" + c.id + "/promote", { version: c.version })
              }
            >
              Add company
            </button>
          )
        ) : (
          <button onClick={() => open("Activity", c)}>Back to company</button>
        )}
      </div>
    </>
  );
}
