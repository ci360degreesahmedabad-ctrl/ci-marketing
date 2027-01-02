import { Discovery } from "./discovery";
import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import {
  Wallet,
  ListChecks,
  Snowflake,
  Trophy,
  ArrowRight,
  ChevronRight,
  Plus,
  SquarePen,
  Newspaper,
  FileText,
  ExternalLink,
} from "lucide-react";
import { stages } from "../../packages/shared/index";
import { api, cash, initials, totals, type Page, type Row } from "./core";
import { SellbirdPanel } from "./sellbird";
export const colors = [
  "#68798e",
  "#466ed0",
  "#8054c0",
  "#bd7b18",
  "#11999d",
  "#078467",
];
export function Badge({ stage }: { stage: string }) {
  const color =
    colors[stages.indexOf(stage as (typeof stages)[number])] || "#67778a";
  return (
    <strong className="badge" style={{ color, backgroundColor: color + "15" }}>
      {stage}
    </strong>
  );
}
export function Metrics({ items }: { items: [string, number | string][] }) {
  return (
    <div className="grid metrics">
      {items.map(([label, n]) => (
        <section key={label}>
          {label}
          <b>{n}</b>
        </section>
      ))}
    </div>
  );
}
function Archived({
  q,
  can,
  save,
}: { q: string; can: boolean } & Pick<Page, "save">) {
  const query = useInfiniteQuery({
    queryKey: ["archived", q],
    initialPageParam: "",
    queryFn: ({ pageParam }) =>
      api(
        "companies?" +
          new URLSearchParams({
            archived: "1",
            q,
            ...(pageParam ? { cursor: pageParam } : {}),
          }),
      ),
    getNextPageParam: (last: Row) => last.next as string | null,
  });
  if (query.error)
    return (
      <p className="error" role="alert">
        {query.error.message}
      </p>
    );
  if (!query.data) return <p role="status">Loading…</p>;
  const found: Row[] = query.data.pages.flatMap((p) => p.items);
  return (
    <>
      {found.map((c) => (
        <div className="line rule" key={c.id}>
          <div>
            <b>{c.name}</b>
            <p>{c.domain}</p>
          </div>
          {can && (
            <button
              onClick={() =>
                save("companies/" + c.id + "/restore", { version: c.version })
              }
            >
              Restore
            </button>
          )}
        </div>
      ))}
      {!found.length && <p>No archived companies.</p>}
      {query.hasNextPage && (
        <button
          disabled={query.isFetchingNextPage}
          onClick={() => query.fetchNextPage()}
        >
          Load more
        </button>
      )}
    </>
  );
}
export function n8nStatus(info?: Row) {
  if (info?.invalid) return "Check configuration";
  if (info?.healthy === false) return "Unavailable";
  if (info?.healthy === true) return "Server reachable";
  return info?.configured ? "Readiness unknown" : "Not configured";
}

export function Sales({
  data,
  save,
  dashboard,
  list,
  open,
  go,
  view,
}: Page & { list: Row[]; dashboard: boolean; view: string }) {
  const [filter, set] = useState(view),
    [q, search] = useState(""),
    [page, turn] = useState(0);
  const n8n = data.integrations?.n8n;
  const [tickResult, setTickResult] = useState("");
  function runTick(scope: "search" | "delivery") {
    if (
      scope === "delivery" &&
      !confirm(
        "Run the CRM delivery check now? This may send one approved message.",
      )
    )
      return;
    setTickResult("");
    save("integrations/n8n/trigger", { scope }, "POST", ({ result }) => {
      setTickResult(
        scope === "search"
          ? result.queued
            ? "Search queued."
            : "No search due."
          : result.claimed
            ? "Delivery attempted. Check the campaign for confirmation."
            : "No delivery attempted.",
      );
    });
  }
  const active = list.filter((c) => c.active),
    won = list.filter((c) => c.won),
    due = list.filter((c) => c.queue),
    cold = active.filter((c) => c.cold);
  const archived = !dashboard && filter === "archived";
  const counts = stages.map(
    (stage) =>
      list.filter((c) => c.status !== "declined" && c.stage === stage).length,
  );
  const a = active.length || 1,
    purple = (100 * cold.length) / a,
    orange = (100 * due.length) / a;
  const items = [
    ["Open pipeline", totals(active), Wallet, "active"],
    ["To do now", due.length, ListChecks, "queue"],
    ["Going cold", cold.length, Snowflake, "cold"],
    ["Orders won", totals(won), Trophy, "won"],
  ] as const;
  const result = dashboard
    ? due.sort((a, b) => String(a.due).localeCompare(String(b.due)))
    : list.filter(
        (c) =>
          (!filter ||
            c[filter] === true ||
            c.stage === filter ||
            c.status === filter) &&
          [c.name, c.owner, c.domain]
            .join(" ")
            .toLowerCase()
            .includes(q.toLowerCase()),
      );
  return (
    <>
      {dashboard && (
        <>
          <div className="grid metrics dash-kpis">
            {items.map(([label, n, Icon, f]) => (
              <button
                key={f}
                className={"kpi-card kpi-" + f}
                onClick={() => go("companies?view=" + f)}
              >
                <span className="line">
                  {label}
                  <i>
                    <Icon />
                  </i>
                </span>
                <b>{n}</b>
              </button>
            ))}
          </div>
          <Discovery {...{ data, save, go, open }} />
          <div className="split">
            <section>
              <div className="line">
                <h2>Sales pipeline</h2>
                <span>{counts.reduce((a, b) => a + b, 0)} companies</span>
              </div>
              {stages.map((stage, i) => (
                <button
                  key={stage}
                  className="bar"
                  onClick={() => go("companies?view=" + stage)}
                >
                  {stage}
                  <span>
                    <i
                      style={{
                        background: colors[i],
                        width: (100 * counts[i]) / Math.max(1, ...counts) + "%",
                      }}
                    />
                  </span>
                  <b>{counts[i]}</b>
                </button>
              ))}
            </section>
            <section>
              <h2>Pipeline health</h2>
              <div
                className="ring"
                style={{
                  background: active.length
                    ? "conic-gradient(#8054ce " +
                      purple +
                      "%, #efaa49 " +
                      purple +
                      "% " +
                      orange +
                      "%, #109784 " +
                      orange +
                      "%)"
                    : "#ebf1f4",
                }}
              >
                <div>
                  <b>{active.length}</b>Active deals
                </div>
              </div>
              {["Going cold", "Due · recent activity", "On track"].map(
                (k, i) => (
                  <div key={k} className="legend">
                    <span
                      style={{ color: ["#8054ce", "#efaa49", "#109784"][i] }}
                    >
                      ●
                    </span>
                    {k}
                    <b>
                      {
                        [
                          cold.length,
                          due.length - cold.length,
                          active.length - due.length,
                        ][i]
                      }
                    </b>
                  </div>
                ),
              )}
            </section>
          </div>
          <details className="ops-fold">
            <summary>Scheduled checks &amp; n8n connection</summary>
            <section>
              <div className="line">
                <div>
                  <h2>n8n automation</h2>
                  <p>
                    {n8n?.invalid
                      ? "Check the n8n URLs, workspace paths and machine keys."
                      : "Check published workflows in n8n. Manual checks run directly in the CRM."}
                  </p>
                </div>
                <div className="row">
                  <span className="pill">{n8nStatus(n8n)}</span>
                  {n8n?.url && (
                    <a
                      href={n8n.url}
                      target="_blank"
                      rel="noreferrer"
                      className="button"
                    >
                      <ExternalLink /> Open n8n
                    </a>
                  )}
                  {data.user.role === "owner" && (
                    <>
                      <button type="button" onClick={() => runTick("search")}>
                        Check search now
                      </button>
                      <button type="button" onClick={() => runTick("delivery")}>
                        Check delivery now
                      </button>
                    </>
                  )}
                </div>
              </div>
              <p>
                <small>
                  Configured scopes: {n8n?.scopes?.join(", ") || "none"}
                  {n8n?.webhookUrl ? ` · Webhook: ${n8n.webhookUrl}` : ""}
                </small>
              </p>
              {tickResult && <p role="status">{tickResult}</p>}
            </section>
          </details>
          <details className="ops-fold">
            <summary>
              Sellbird activity, follow-ups &amp; sales playbooks
            </summary>
            <SellbirdPanel role={String(data.user.role || "")} save={save} />
          </details>
        </>
      )}
      <section>
        <div className="line">
          <h2>
            {dashboard ? "To do now" : "Companies"}{" "}
            {!archived && <small>{result.length}</small>}
          </h2>
          {dashboard ? (
            <button onClick={() => go("companies")}>
              <ArrowRight /> All companies
            </button>
          ) : (
            <div className="row">
              <input
                aria-label="Search companies"
                type="search"
                value={q}
                placeholder="Search companies"
                onChange={(e) => {
                  turn(0);
                  search(e.target.value);
                }}
              />
              <select
                aria-label="Filter deals"
                value={filter}
                onChange={(e) => {
                  turn(0);
                  set(e.target.value);
                }}
              >
                <option value="">All stages</option>
                {items.map(([label, , , key]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
                {stages.map((s) => (
                  <option key={s}>{s}</option>
                ))}
                <option value="declined">Declined</option>
                <option value="archived">Archived</option>
              </select>
            </div>
          )}
        </div>
        {archived ? (
          <Archived q={q} can={data.user.role !== "member"} save={save} />
        ) : (
          <>
            <div className="deal labels">
              {[
                "Company",
                "Stage",
                "Owner",
                "Value",
                "Next step",
                "Due date",
              ].map((x) => (
                <small key={x}>{x}</small>
              ))}
            </div>
            {result.slice(page * 15, page * 15 + 15).map((c) => (
              <button
                key={c.id}
                className="deal"
                onClick={() => open("Activity", c)}
              >
                <span className="company">
                  <i>{initials(c.name)}</i>
                  {c.name}
                </span>
                <span>
                  <Badge
                    stage={c.status === "declined" ? "Declined" : c.stage}
                  />
                </span>
                <span>{c.owner || "Unassigned"}</span>
                <span>{cash(c.amount, c.currency)}</span>
                <span>{c.title || "—"}</span>
                <span>
                  {c.cold ? <em className="cold">Going cold</em> : c.due || "—"}
                </span>
                <ChevronRight />
              </button>
            ))}
            {!result.length && (
              <p>
                {dashboard ? "No follow-ups due." : "No matching companies."}
              </p>
            )}
            {result.length > 15 && (
              <div className="row">
                <button disabled={!page} onClick={() => turn(page - 1)}>
                  Previous
                </button>
                Page {page + 1}
                <button
                  disabled={(page + 1) * 15 >= result.length}
                  onClick={() => turn(page + 1)}
                >
                  Next
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
}
export function Library({
  data,
  table,
  open,
}: Page & { table: "news" | "resources" }) {
  const [q, set] = useState("");
  const filtered = data[table].filter((r) =>
    [r.title, r.category, r.body]
      .join(" ")
      .toLowerCase()
      .includes(q.toLowerCase()),
  );
  return (
    <>
      <input
        type="search"
        aria-label={"Search " + table}
        className="local"
        placeholder={"Search " + table}
        value={q}
        onChange={(e) => set(e.target.value)}
      />
      <div className="grid library">
        {filtered.map((r) => (
          <section key={r.id}>
            <div className="line">
              <i>{table === "news" ? <Newspaper /> : <FileText />}</i>
              <em>{r.category}</em>
            </div>
            <small>
              {r.posted} · {table}
            </small>
            <h2>{r.title}</h2>
            <p>{r.body}</p>
            <div className="row">
              {r.url && (
                <a
                  className="btn"
                  href={r.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink />
                  Open
                </a>
              )}
              {data.user.role !== "member" && (
                <button
                  onClick={() =>
                    open(table === "news" ? "Edit news" : "Edit resource", {
                      ...r,
                      table,
                    })
                  }
                >
                  <SquarePen />
                  Edit
                </button>
              )}
            </div>
          </section>
        ))}
      </div>
      {!filtered.length && <p>No matches</p>}
    </>
  );
}
export function Team({
  data,
  can,
  owner,
  open,
  save,
}: Page & { can: boolean; owner: boolean }) {
  return (
    <>
      <section>
        <div className="line">
          <h2>Sales team</h2>
          {can && (
            <button onClick={() => open("Add rep", { table: "reps" })}>
              <Plus />
              Add rep
            </button>
          )}
        </div>
        <div className="team labels">
          {[
            "Sales rep",
            "Assigned",
            "To do now",
            "Open pipeline",
            "Orders",
          ].map((k) => (
            <small key={k}>{k}</small>
          ))}
        </div>
        {data.reps.map((r) => {
          const deals = data.companies.filter((c) => c.repId === r.id);
          return (
            <div className="team" key={r.id}>
              <b>{r.name}</b>
              <span data-label="Assigned">{deals.length}</span>
              <span data-label="To do">
                {deals.filter((d) => d.queue).length}
              </span>
              <span data-label="Pipeline">
                {totals(deals.filter((d) => d.active))}
              </span>
              <span data-label="Orders">
                {deals.filter((d) => d.won).length}
              </span>
              {can && (
                <button
                  onClick={() => open("Edit rep", { ...r, table: "reps" })}
                >
                  Edit
                </button>
              )}
            </div>
          );
        })}
      </section>
      <div className="split">
        <section>
          <div className="line">
            <h2>Price sheet</h2>
            {can && (
              <button onClick={() => open("Add service", { table: "prices" })}>
                <Plus />
                Add service
              </button>
            )}
          </div>
          {data.prices.map((r) => (
            <div className="line rule" key={r.id}>
              {r.name}
              <b>{cash(r.amount, r.currency)}</b>
              {can && (
                <button
                  onClick={() =>
                    open("Edit service", { ...r, table: "prices" })
                  }
                >
                  Edit
                </button>
              )}
            </div>
          ))}
        </section>
        <section>
          <h2>Workspace access</h2>
          {[...data.team.members, ...data.team.invites].map((m) => (
            <div className="line rule" key={m.id}>
              {m.email}
              <em>
                {m.expires ? "Invited" : m.superAdmin ? "super admin" : m.role}
              </em>
              {data.user.superAdmin && !m.expires && m.id !== data.user.id && (
                <button
                  onClick={() => {
                    if (confirm("Create a password reset code?"))
                      save("team/" + m.id + "/reset", {});
                  }}
                >
                  Reset password
                </button>
              )}
              {owner && m.role !== "owner" && (
                <button
                  onClick={() => {
                    if (confirm("Revoke access?"))
                      save("team/" + m.id + "/revoke", { invite: !!m.expires });
                  }}
                >
                  Revoke
                </button>
              )}
            </div>
          ))}
          {owner && (
            <button onClick={() => open("Invite")}>Invite teammate</button>
          )}
        </section>
      </div>
    </>
  );
}
