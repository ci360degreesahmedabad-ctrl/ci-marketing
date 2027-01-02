import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  ArrowUpRight,
  Building2,
  Globe2,
  Inbox,
  Radar,
  Search,
  Sparkles,
  Workflow,
  ChevronRight,
  RefreshCw,
  CircleCheck,
  Clock3,
} from "lucide-react";
import { api, type Page, type Row } from "./core";
import "./discovery.css";

const label = (s: string) =>
  ({
    off: "Not researched",
    queued: "Queued",
    running: "Researching",
    needs_review: "Needs review",
    failed: "Failed",
    complete: "Researched",
    cancelled: "Cancelled",
  })[s] || s;
function time(value: string, zone: string) {
  return new Date(value).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: zone,
  });
}

export function Discovery({ data, save, open, go }: Page) {
  const owner = data.user.role === "owner";
  const [brief, setBrief] = useState(
    String(data.rules.brief || "").slice(0, 1200),
  );
  const [urls, setUrls] = useState(data.rules.sources?.join("\n") || "");
  const [sourceMode, setSourceMode] = useState<"index" | "urls">("index");
  const [connectionId, setConnectionId] = useState("");
  const [filterCity, setFilterCity] = useState("");
  const [filterIndustry, setFilterIndustry] = useState("");
  const [requireIntent, setRequireIntent] = useState(false);
  const [tab, setTab] = useState("all");
  const [expanded, setExpanded] = useState(false);
  const [route, setRoute] = useState("");
  const [message, setMessage] = useState("");
  const query = useQuery({
    queryKey: ["discovery", data.user.w],
    queryFn: () => api("discovery"),
    refetchInterval: (q) =>
      ["waiting", "queued", "running"].includes(q.state.data?.latest?.status) ||
      Number(q.state.data?.counts.pending)
        ? 3000
        : 15000,
  });
  if (!query.data)
    return query.error ? (
      <section role="alert">
        Could not load lead activity.{" "}
        <button onClick={() => query.refetch()}>Retry</button>
      </section>
    ) : (
      <section>Loading lead activity…</section>
    );
  const d = query.data,
    last = d.latest,
    via = route || (d.n8n ? "n8n" : "direct");
  const sourcesList: Row[] = d.dataSources || [];
  const activeConn =
    sourcesList.find((s: Row) => s.id === connectionId) ||
    sourcesList.find((s: Row) => s.status === "active") ||
    null;
  const effectiveMode =
    sourceMode === "index" && activeConn ? "index" : "urls";
  const running = ["waiting", "queued", "running"].includes(last?.status);
  const rows: Row[] = [
    ...d.inbox.map((r: Row) => ({ ...r, incoming: true })),
    ...d.leads,
  ]
    .filter(
      (r) => tab === "all" || (tab === "inbox" ? r.incoming : !r.incoming),
    )
    .sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
  const available = d.demo || d.claude;
  return (
    <div className="discovery">
      <div className="discover-grid">
        <section className="discover-launch">
          <div className="line">
            <small>
              <Radar /> Lead discovery
            </small>
            <span className="engine">
              {d.demo
                ? "Demo · fictional directory"
                : d.claude
                  ? "Claude configured"
                  : "AI setup required"}
            </span>
          </div>
          <h2>Find new customers</h2>
          {owner ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                setMessage("");
                const urlList = urls.trim().split(/\s+/).filter(Boolean);
                const payload =
                  effectiveMode === "index" && activeConn
                    ? {
                        brief,
                        via,
                        source: {
                          kind: "google_cloud_index",
                          connectionId: activeConn.id,
                        },
                        filters: {
                          ...(filterCity.trim()
                            ? { city: filterCity.trim() }
                            : {}),
                          ...(filterIndustry.trim()
                            ? { industry: filterIndustry.trim() }
                            : {}),
                          services: [],
                          requireExplicitIntent: requireIntent,
                        },
                        maxRecords: 10,
                        maxPagesPerCompany: 2,
                      }
                    : {
                        brief,
                        via,
                        urls: urlList,
                      };
                save("discovery", payload, "POST", () => setExpanded(false));
              }}
            >
              <textarea
                aria-label="Target customers"
                required
                minLength={5}
                maxLength={1200}
                value={brief}
                onChange={(e) => setBrief(e.target.value)}
                placeholder="e.g. Packaging manufacturers in Ahmedabad looking for website redesign and lead generation"
                rows={2}
              />
              <div className="line">
                <button
                  type="button"
                  className="source-toggle"
                  aria-expanded={expanded}
                  onClick={() => setExpanded(!expanded)}
                >
                  <Globe2 />
                  {effectiveMode === "index" && activeConn
                    ? "Google Cloud index"
                    : urls.trim()
                      ? urls.trim().split(/\s+/).length === 1
                        ? "1 source"
                        : urls.trim().split(/\s+/).length + " sources"
                      : "Choose sources"}{" "}
                  · {via === "n8n" ? "n8n" : "Direct"} <ChevronRight />
                </button>
                <button
                  className="start-search"
                  disabled={
                    running ||
                    !available ||
                    (effectiveMode === "urls" && !d.demo && !urls.trim())
                  }
                >
                  <Search />
                  {running
                    ? "Searching…"
                    : d.demo
                      ? "Find sample leads"
                      : "Find leads"}
                </button>
              </div>
              {(expanded ||
                (!d.demo && !urls.trim() && effectiveMode === "urls")) && (
                <div className="source-fields">
                  <label>
                    Search method
                    <select
                      value={effectiveMode}
                      onChange={(e) =>
                        setSourceMode(e.target.value as "index" | "urls")
                      }
                    >
                      <option value="index" disabled={!sourcesList.length}>
                        Google Cloud index
                        {!sourcesList.length
                          ? " · No business sources connected"
                          : ""}
                      </option>
                      <option value="urls">Research approved URLs (max 6)</option>
                    </select>
                  </label>
                  <label>
                    Run through
                    <select
                      value={via}
                      onChange={(e) => setRoute(e.target.value)}
                    >
                      <option value="direct">CRM worker</option>
                      <option value="n8n" disabled={!d.n8n}>
                        n8n workflow{!d.n8n ? " · setup needed" : ""}
                      </option>
                    </select>
                  </label>
                  {effectiveMode === "index" && activeConn ? (
                    <>
                      <label className="span-all">
                        Approved business source ({activeConn.recordCount} rows)
                        <select
                          value={activeConn.id}
                          onChange={(e) => setConnectionId(e.target.value)}
                        >
                          {sourcesList.map((s: Row) => (
                            <option
                              key={s.id}
                              value={s.id}
                              disabled={s.status !== "active"}
                            >
                              {s.name} ({s.recordCount} rows · {s.status})
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        City filter
                        <input
                          value={filterCity}
                          onChange={(e) => setFilterCity(e.target.value)}
                          placeholder="e.g. Ahmedabad"
                        />
                      </label>
                      <label>
                        Industry filter
                        <input
                          value={filterIndustry}
                          onChange={(e) => setFilterIndustry(e.target.value)}
                          placeholder="e.g. packaging manufacturing"
                        />
                      </label>
                      <label className="span-all">
                        <input
                          type="checkbox"
                          checked={requireIntent}
                          onChange={(e) => setRequireIntent(e.target.checked)}
                        />{" "}
                        Require explicit buying intent (excludes unknown intent)
                      </label>
                    </>
                  ) : (
                    <label className="span-all">
                      Up to six public HTTPS pages, one per line
                      <textarea
                        rows={3}
                        value={urls}
                        onChange={(e) => setUrls(e.target.value)}
                        placeholder="https://directory.example/companies"
                      />
                    </label>
                  )}
                  <p className="span-all">
                    {d.demo
                      ? "Demo mode · deterministic matching against the fictional directory (cap 10 records, 2 pages/company). No public sites or paid AI are contacted."
                      : "Limits: max 10 indexed records / 2 pages per company, or 6 direct URLs · Approved hosts: " +
                        (d.hosts.join(", ") ||
                          "Set ALLOWED_HOSTS on the server")}
                  </p>
                </div>
              )}
            </form>
          ) : (
            <p>
              Workspace owners run searches. Everyone on the team can inspect
              matching companies and their sources below.
            </p>
          )}
          <div className="run-line" role="status">
            <span>
              {!available ? (
                "Set up Claude and approve a research budget."
              ) : last ? (
                <>
                  {last.status === "complete" ? <CircleCheck /> : <Clock3 />}{" "}
                  {last.status[0].toUpperCase() + last.status.slice(1)} ·{" "}
                  {last.found} new · {last.duplicates} duplicates
                </>
              ) : (
                "No searches yet"
              )}
            </span>
            <button type="button" onClick={() => go("leads?view=history")}>
              Run history <ArrowUpRight />
            </button>
          </div>
          {last?.error && <p>{last.error}</p>}
        </section>
        <section className="website-intake">
          <div className="line">
            <h2>
              <Globe2 /> Website enquiries
            </h2>
            <span className="source-state">
              {d.forms ? d.forms + " active" : "Setup"}
            </span>
          </div>
          <p>
            Route form submissions to your team and research the company from
            its public website.
          </p>
          <div className="line auto-line">
            <span>
              <Sparkles /> Auto-research
            </span>
            {owner ? (
              <button
                role="switch"
                aria-label="Automatic enquiry research"
                aria-checked={d.auto}
                disabled={!available && !d.auto}
                onClick={() => save("discovery/settings", { auto: !d.auto })}
              >
                <span />
                {d.auto ? "On" : "Off"}
              </button>
            ) : (
              <b>{d.auto ? "On" : "Off"}</b>
            )}
          </div>
          <div className="inbox-numbers">
            {[
              [d.counts.incoming, "Open"],
              [d.counts.pending, "In research"],
              [d.counts.enriched, "Researched"],
            ].map(([value, text]) => (
              <div key={text}>
                <b>{value}</b>
                {text}
              </div>
            ))}
          </div>
          <div className="line">
            <button
              className="connect-site"
              onClick={() =>
                go(owner ? "enquiries?view=bindings" : "enquiries")
              }
            >
              {owner
                ? d.forms
                  ? "Manage forms"
                  : "Connect website"
                : "View enquiries"}{" "}
              <ArrowRight />
            </button>
            {owner && d.demo && (
              <button
                className="link"
                onClick={() =>
                  save("discovery/sample", {}, "POST", () => {
                    setTab("inbox");
                    setMessage("Demo enquiry received.");
                  })
                }
              >
                Test enquiry
              </button>
            )}
          </div>
          {message && <p role="status">{message}</p>}
        </section>
      </div>
      <section className="team-inbox">
        <div className="line">
          <h2>
            <Inbox /> Team lead inbox
          </h2>
          <div className="row">
            <div className="inbox-filters">
              {[
                ["all", "Recent"],
                ["inbox", "Enquiries · " + d.counts.incoming],
                ["review", "Review · " + d.counts.review],
              ].map(([key, text]) => (
                <button
                  aria-pressed={tab === key}
                  key={key}
                  onClick={() => setTab(key)}
                >
                  {text}
                </button>
              ))}
            </div>
            <button
              className="refresh-leads"
              aria-label="Refresh lead inbox"
              onClick={() => query.refetch()}
            >
              <RefreshCw />
            </button>
          </div>
        </div>
        {query.isError && (
          <p role="alert">Refresh failed. Showing the last saved view.</p>
        )}
        {!rows.length && (
          <p className="empty-inbox">
            No open items here. Search for companies or connect a form to
            receive enquiries.
          </p>
        )}
        {rows.slice(0, 5).map((r) => (
          <button
            className="inbox-item"
            key={r.id}
            onClick={() =>
              r.incoming
                ? go("enquiries?id=" + r.id)
                : open("Profile", { ...r, table: "leads" })
            }
          >
            <i className={r.incoming ? "inbound" : ""}>
              {r.incoming ? <Globe2 /> : <Building2 />}
            </i>
            <span>
              <b>
                {r.incoming
                  ? r.companyName || r.contactName || r.service
                  : r.name}
              </b>
              <span>{r.incoming ? r.service : r.domain}</span>
            </span>
            <span>
              {r.incoming ? r.owner || "Awaiting assignment" : "Company search"}
              <span>
                {r.incoming && r.responseDueAt
                  ? "Due " + time(r.responseDueAt, data.user.zone)
                  : time(r.created, data.user.zone)}
              </span>
            </span>
            <span
              className={"inbox-label " + (r.researchStatus || "candidate")}
            >
              {r.incoming
                ? label(r.researchStatus)
                : "Fit " + r.score + " · Review"}
            </span>
            <ChevronRight />
          </button>
        ))}
        <div className="line inbox-links">
          <span>
            <Workflow /> Shared with your workspace
          </span>
          <div className="row">
            <button onClick={() => go("enquiries")}>
              All enquiries <ArrowRight />
            </button>
            <button onClick={() => go("leads?view=review")}>
              Review companies <ArrowRight />
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

export function CompanyResearch({
  item,
  can,
  save,
}: {
  item: Row;
  can: boolean;
  save: Page["save"];
}) {
  const info = item.researchData;
  return (
    <div className="company-research">
      <div className="line">
        <h3>
          <Sparkles /> Company research
        </h3>
        <em>{label(item.researchStatus)}</em>
      </div>
      <p>
        {[
          item.contactName,
          item.companyName,
          item.contactEmail,
          item.contactPhone,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {info?.message && <p>{info.message}</p>}
      {info?.facts && (
        <>
          <strong>
            {info.name} {info.demo ? "· Sample data" : ""}
          </strong>
          <p>
            {info.demo ? (
              info.domain
            ) : (
              <a href={info.url} target="_blank" rel="noreferrer">
                {info.domain} <ArrowUpRight />
              </a>
            )}{" "}
            · {new Date(info.observedAt).toLocaleString()}
          </p>
          {info.facts.map((f: Row, i: number) => (
            <details key={i}>
              <summary>
                {f.field} · {f.detail} {f.currency} {f.fiscalYear}
              </summary>
              <p>{f.excerpt}</p>
            </details>
          ))}
        </>
      )}
      {can &&
        item.status === "open" &&
        !["running", "queued"].includes(item.researchStatus) && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              save("enquiries/" + item.id + "/research", {
                website: new FormData(e.currentTarget).get("website"),
              });
            }}
          >
            <label>
              Company website
              <input
                type="url"
                name="website"
                defaultValue={
                  item.researchHost ? "https://" + item.researchHost : ""
                }
                placeholder="https://company.example"
              />
            </label>
            <button>
              <Search /> {info ? "Research again" : "Research company"}
            </button>
          </form>
        )}
    </div>
  );
}
