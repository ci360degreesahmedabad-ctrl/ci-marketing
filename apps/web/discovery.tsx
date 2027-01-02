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
    data.demo
      ? "Packaging manufacturers in Ahmedabad"
      : String(data.rules.brief || "").slice(0, 1200),
  );
  const [urls, setUrls] = useState(data.rules.sources?.join("\n") || "");
  const [sourceMode, setSourceMode] = useState<"index" | "urls">("index");
  const [connectionId, setConnectionId] = useState("");
  const [filterCountry, setFilterCountry] = useState("");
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
  const current = query.data?.latest;
  const run = useQuery({
    queryKey: ["discovery", "run", data.user.w, current?.id, current?.status],
    queryFn: () => api("discovery/runs/" + current.id),
    enabled: current?.discovery?.source?.kind === "google_cloud_index",
    refetchInterval: current?.status === "running" ? 2500 : false,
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
    sourcesList.find(
      (s: Row) => s.id === connectionId && s.status === "active",
    ) ||
    sourcesList.find((s: Row) => s.status === "active") ||
    null;
  const effectiveMode = sourceMode === "index" && activeConn ? "index" : "urls";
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
                          ...(filterCountry.trim()
                            ? { country: filterCountry.trim() }
                            : {}),
                          services: [],
                          requireExplicitIntent: requireIntent,
                        },
                        maxRecords: 10,
                        maxPagesPerCompany: 1,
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
                    (effectiveMode === "index" &&
                      (!activeConn?.ready || !activeConn.recordCount)) ||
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
                      <option value="urls">
                        Research approved URLs (max 6)
                      </option>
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
                      <label>
                        Country code
                        <input
                          value={filterCountry}
                          maxLength={2}
                          placeholder="IN"
                          onChange={(e) =>
                            setFilterCountry(e.target.value.toUpperCase())
                          }
                        />
                      </label>
                      <label className="span-all">
                        <input
                          type="checkbox"
                          checked={requireIntent}
                          onChange={(e) => setRequireIntent(e.target.checked)}
                        />{" "}
                        Require verified intent (all current directory records
                        have unknown intent)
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
                      ? "Demo mode · deterministic matching against the fictional directory (cap 10 records, one approved page per company). No public sites or paid AI are contacted."
                      : "Up to 10 indexed companies, one page each, or six direct URLs. Approved hosts · " +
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
          {run.data && (
            <details className="run-detail">
              <summary>
                {last.discovery.via === "n8n" ? "n8n" : "CRM worker"} ·{" "}
                {run.data.counts.matched} processed · {last.pages} pages read
              </summary>
              {run.data.rows.map((r: Row) => (
                <p key={r.id}>
                  <strong>{r.company}</strong> ·{" "}
                  {r.outcome.replaceAll("_", " ")}
                  {r.scoreBreakdown && " · Fit " + r.score + "/100"}
                  <br />
                  {r.reason}
                </p>
              ))}
            </details>
          )}
          {owner && !d.demo && (
            <details
              className="run-detail"
              open={!activeConn || !activeConn.ready}
            >
              <summary>Manage business sources</summary>
              {!activeConn && (
                <p>
                  No active source. Add an authorized catalog or enter approved
                  URLs.
                </p>
              )}
              {activeConn && (
                <>
                  <p>
                    {activeConn.name} · {activeConn.recordCount} records
                    <br />
                    Connection ID <code>{activeConn.id}</code>
                  </p>
                  {!activeConn.ready && (
                    <p>
                      Check source permissions, expiry and the server’s Google
                      Cloud binding for this ID.
                    </p>
                  )}
                  <a href="/api/v1/data-sources/sample-csv">Sample CSV</a> ·{" "}
                  <a
                    href={
                      "/api/v1/data-sources/" + activeConn.id + "/index.ndjson"
                    }
                  >
                    Export Google index
                  </a>
                  <label>
                    Import authorized CSV
                    <input
                      type="file"
                      accept=".csv"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        e.target.value = "";
                        if (file.size > 500000) {
                          setMessage("CSV exceeds 500 KB");
                          return;
                        }
                        save(
                          "data-sources/" + activeConn.id + "/import-csv",
                          { csv: await file.text() },
                          "POST",
                          () => void query.refetch(),
                        );
                      }}
                    />
                  </label>
                  <p>
                    Import the updated index into your dedicated Google Cloud
                    search app before running discovery.
                  </p>
                </>
              )}
              <form
                className="source-fields"
                onSubmit={(e) => {
                  e.preventDefault();
                  const form = new FormData(e.currentTarget);
                  save(
                    "data-sources",
                    {
                      name: form.get("name"),
                      supplier: form.get("supplier"),
                      licenseRef: form.get("licenseRef"),
                      allowedHosts: String(form.get("hosts"))
                        .split(/[\s,]+/)
                        .filter(Boolean),
                    },
                    "POST",
                    (r) => {
                      setConnectionId(r.id);
                      setSourceMode("index");
                      setExpanded(true);
                      void query.refetch();
                    },
                  );
                }}
              >
                <label>
                  Source name
                  <input required name="name" />
                </label>
                <label>
                  Supplier
                  <input required name="supplier" />
                </label>
                <label>
                  License reference
                  <input required name="licenseRef" minLength={2} />
                </label>
                <label>
                  Approved domains
                  <input required name="hosts" placeholder="company.example" />
                </label>
                <label className="span-all">
                  <input type="checkbox" required /> I have permission to index
                  these records, read the approved pages, use Claude and retain
                  business facts.
                </label>
                <button type="submit">Add source</button>
              </form>
            </details>
          )}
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
        {rows.slice(0, tab === "all" ? 5 : 12).map((r) => (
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
