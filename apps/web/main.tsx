import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  BrowserRouter,
  NavLink,
  useLocation,
  useNavigate,
} from "react-router-dom";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import {
  LayoutDashboard,
  Building2,
  Newspaper,
  FolderOpen,
  Users,
  Sparkles,
  Send,
  Menu,
  RefreshCw,
  LogOut,
  CircleHelp,
  Plus,
  MessageCircle,
  Settings,
  Inbox,
  Briefcase,
  BarChart3,
} from "lucide-react";
import { day } from "../../packages/shared/index";
import {
  api,
  Auth,
  Dialog,
  initials,
  Logo,
  type Data,
  type Page,
  type Row,
} from "./core";
import { Sales, Library, Team } from "./sales";
import { Leads, Outreach } from "./leads";
import { Enquiries } from "./enquiries";
import { Delivery } from "./delivery";
import { Reports } from "./reports";
import { Forms } from "./forms";
import "@fontsource-variable/inter";
import "./style.css";
const client = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});
const routes = [
  ["", "Dashboard", LayoutDashboard],
  ["companies", "Companies", Building2],
  ["news", "News", Newspaper],
  ["resources", "Resources", FolderOpen],
  ["team", "Team", Users],
  ["leads", "AI leads", Sparkles],
  ["outreach", "Outreach", Send],
  ["enquiries", "Enquiries", Inbox],
  ["delivery", "Delivery", Briefcase],
  ["reports", "Reports", BarChart3],
] as const;
const tables = [
  "dashboard",
  "news",
  "resources",
  "reps",
  "prices",
  "campaigns",
  "team",
  "runs",
  "leads",
  "search-rules",
  "integrations",
];
const fetchTables = async (names: string[]) => {
  const records = Object.fromEntries(
    await Promise.all(names.map(async (t) => [t, await api(t)])),
  );
  if (records["search-rules"]) records.rules = records["search-rules"];
  if (records.dashboard) records.companies = records.dashboard;
  return records;
};
// What each kind of save can change. Anything not listed reloads the workspace.
const affected: Record<string, string[]> = {
  companies: ["dashboard", "campaigns"],
  contacts: ["campaigns"],
  campaigns: ["campaigns"],
  leads: ["leads", "dashboard", "runs"],
  "search-rules": ["search-rules"],
  news: ["news"],
  resources: ["resources"],
  prices: ["prices"],
  reps: ["reps", "dashboard"],
  team: ["team"],
  enquiries: [],
  discovery: [],
  "intake-bindings": [],
  "routing-rules": [],
  suppressions: [],
  connectors: [],
  quotes: [],
  projects: [],
  invoices: [],
  reports: [],
};
async function load() {
  const config = await api("auth/config");
  document.title = config.brand + " | Prospect Desk";
  let user: Row;
  try {
    user = await api("workspaces");
  } catch (e) {
    if ((e as Error).message === "Sign in required") return { config };
    throw e;
  }
  const records = await fetchTables(tables);
  return {
    config,
    data: {
      ...records,
      ...config,
      user,
    } as Data,
  };
}
function App() {
  const query = useQuery({ queryKey: ["workspace"], queryFn: load });
  const [search, find] = useState(""),
    [rep, filter] = useState(""),
    [drawer, menu] = useState(false),
    [modal, show] = useState<{ kind: string; item: Row } | null>(null),
    [error, warn] = useState(""),
    [toast, tell] = useState(""),
    [busy, setBusy] = useState(false);
  const location = useLocation(),
    navigate = useNavigate();
  const path = location.pathname.slice(1),
    tab = new URLSearchParams(location.search).get("view") || "";
  useEffect(() => {
    menu(false);
    window.scrollTo(0, 0);
  }, [location]);
  useEffect(() => {
    if (toast) {
      const t = setTimeout(() => tell(""), 3200);
      return () => clearTimeout(t);
    }
  }, [toast]);
  if (query.isPending) return <p className="loading">Loading workspace…</p>;
  if (!query.data)
    return (
      <div className="loading" role="alert">
        {query.error?.message}
        <button onClick={() => query.refetch()}>Retry</button>
      </div>
    );
  const { data, config } = query.data;
  if (!data) return <Auth config={config} reload={() => query.refetch()} />;
  const { user, brand } = data,
    can = user.role !== "member",
    owner = user.role === "owner";
  const open: Page["open"] = (kind, item = {}) => {
    menu(false);
    warn("");
    show(kind ? { kind, item } : null);
  };
  const go = (url: string) => {
    if (url.startsWith("leads")) void query.refetch();
    open("");
    find("");
    navigate("/" + url);
  };
  const save: Page["save"] = async (p, b = {}, method = "POST", after) => {
    if (busy) return;
    setBusy(true);
    warn("");
    try {
      const out = await api(p, b, user.csrf, method);
      const names = affected[p.split("/")[0]];
      if (names) {
        const fresh = await fetchTables(names);
        client.setQueryData<Awaited<ReturnType<typeof load>>>(
          ["workspace"],
          (old) =>
            old?.data ? { ...old, data: { ...old.data, ...fresh } } : old,
        );
      } else {
        const r = await query.refetch();
        if (r.error) throw r.error;
      }
      if (
        p.startsWith("discovery") ||
        p.startsWith("enquiries") ||
        p.startsWith("intake-bindings") ||
        p.startsWith("leads")
      ) {
        void client.invalidateQueries({ queryKey: ["discovery"] });
        void client.invalidateQueries({ queryKey: ["enquiries"] });
      }
      if (p.startsWith("companies"))
        void client.invalidateQueries({ queryKey: ["archived"] });
      if (
        p.startsWith("quotes") ||
        p.startsWith("projects") ||
        p.startsWith("invoices")
      )
        void client.invalidateQueries({ queryKey: ["delivery"] });
      if (p.startsWith("reports") || p.startsWith("invoices"))
        void client.invalidateQueries({ queryKey: ["reports"] });
      if (
        p.startsWith("enquiries") ||
        p.startsWith("intake-bindings") ||
        p.startsWith("routing-rules") ||
        p.startsWith("suppressions") ||
        p.startsWith("connectors")
      )
        void client.invalidateQueries({ queryKey: ["enquiries"] });
      show(null);
      tell(
        p === "discovery"
          ? "Search queued"
          : p === "discovery/sample"
            ? "Demo enquiry received"
            : "Saved",
      );
      if (after) after(out);
      else if (out.token) open("Invitation code", out);
      else if (out.reset) open("Reset code", out);
    } catch (e) {
      warn((e as Error).message);
      document.querySelector("dialog")?.scrollTo(0, 0);
    } finally {
      setBusy(false);
    }
  };
  const props = { data, open, go, save };
  const list = data.companies.filter((c) => !rep || c.repId === rep);
  const today = day(user.zone);
  const desc = [
    "Your pipeline and priorities for " +
      new Date(today + "T12:00:00Z").toLocaleDateString("en-US", {
        weekday: "long",
        month: "long",
        day: "numeric",
        timeZone: "UTC",
      }),
    "Manage your pipeline and record sales activity.",
    "Market updates and signals from your team.",
    "Presentations, templates and sales material.",
    "Assignments, workspace access and service pricing.",
    "Find companies that match your brief and review them before adding them to your pipeline.",
    "Personalized email and LinkedIn sequences for decision makers.",
    "First-party client enquiries, consent evidence, assignments and form bindings.",
    "Quote versions, discount authority, idempotent order handoff and approval-controlled delivery.",
    "Reconciled attribution, missing data flags and owner-approved client reporting snapshots.",
  ];
  const index = Math.max(
    0,
    routes.findIndex((r) => r[0] === path),
  );
  const results = search.trim()
    ? ["companies", "news", "resources", "leads"]
        .flatMap((t) =>
          (t === "companies" ? list : (data as Row)[t])
            .filter((r: Row) =>
              [r.name, r.title, r.body, r.domain, r.notes]
                .join(" ")
                .toLowerCase()
                .includes(search.toLowerCase()),
            )
            .map((item: Row) => ({ t, item })),
        )
        .slice(0, 10)
    : [];
  return (
    <div aria-busy={busy}>
      {drawer && (
        <button
          aria-label="Close navigation"
          className="veil"
          onClick={() => menu(false)}
        />
      )}
      <aside className={drawer ? "shown" : ""}>
        <Logo brand={brand} />
        <small>Prospect desk</small>
        <nav>
          {routes.map(([route, label, Icon]) => (
            <NavLink
              key={route}
              to={"/" + route}
              end
              onClick={() => {
                find("");
                menu(false);
              }}
            >
              <Icon />
              {label}
            </NavLink>
          ))}
        </nav>
        <footer>
          <button onClick={() => open("Settings")}>
            <Settings />
            Settings
          </button>
          <button onClick={() => open("Help")}>
            <CircleHelp />
            Help
          </button>
          <button
            onClick={() =>
              save("auth/logout", {}, "POST", () => {
                filter("");
                go("");
              })
            }
          >
            <LogOut />
            Sign out
          </button>
          <div>
            {user.email}
            <p>
              {user.role} · {user.zone}
            </p>
          </div>
        </footer>
      </aside>
      <main className="desk">
        <header>
          <button
            className="mobile"
            aria-label="Menu"
            onClick={() => menu(true)}
          >
            <Menu />
          </button>
          <div className="search">
            <input
              aria-label="Global search"
              type="search"
              placeholder="Search companies, news, resources and leads…"
              value={search}
              onChange={(e) => find(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") find("");
              }}
            />
            {search && (
              <section className="results">
                {!results.length && "No results"}
                {results.map(({ item, t }) => (
                  <button
                    key={item.id}
                    onClick={() => {
                      find("");
                      open(
                        t === "companies"
                          ? "Activity"
                          : t === "leads"
                            ? "Profile"
                            : "Read",
                        { ...item, table: t },
                      );
                    }}
                  >
                    {item.name || item.title}
                    <small>{t}</small>
                  </button>
                ))}
              </section>
            )}
          </div>
          <span>View as</span>
          <select
            aria-label="Salesperson"
            value={rep}
            onChange={(e) => filter(e.target.value)}
          >
            <option value="">All team</option>
            {data.reps.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          <button aria-label="Refresh" onClick={() => query.refetch()}>
            <RefreshCw className={query.isFetching ? "spin" : ""} />
          </button>
          <button
            className="avatar"
            aria-label="Workspace settings"
            onClick={() => open("Settings")}
          >
            {initials(user.email)}
          </button>
        </header>
        <div className="content">
          <div className="line heading">
            <div>
              <h1>{routes[index][1]}</h1>
              <p>{desc[index]}</p>
            </div>
            <div className="row">
              {!index && (
                <button onClick={() => open("WhatsApp action list", { list })}>
                  <MessageCircle />
                  WhatsApp action list
                </button>
              )}
              {can && index <= 1 && (
                <button
                  className="primary"
                  onClick={() => open("Add company", { repId: rep })}
                >
                  <Plus />
                  Add company
                </button>
              )}
              {can && (index === 2 || index === 3) && (
                <button
                  className="primary"
                  onClick={() =>
                    open(index === 2 ? "Add news" : "Add resource", {
                      table: path,
                    })
                  }
                >
                  <Plus />
                  {index === 2 ? "Add news" : "Add resource"}
                </button>
              )}
              {data.demo && index >= 5 && <em>Sample data · Offline</em>}
            </div>
          </div>
          {!modal && (error || query.error) && (
            <p className="error" role="alert">
              {error || query.error?.message}
            </p>
          )}
          {index <= 1 ? (
            <Sales
              {...props}
              key={path + tab + rep}
              dashboard={!index}
              list={list}
              view={tab}
            />
          ) : index <= 3 ? (
            <Library
              {...props}
              table={index === 2 ? "news" : "resources"}
              key={path}
            />
          ) : index === 4 ? (
            <Team {...props} can={can} owner={owner} />
          ) : index === 5 ? (
            <Leads {...props} view={tab} />
          ) : index === 6 ? (
            <Outreach {...props} />
          ) : index === 7 ? (
            <Enquiries {...props} can={can} owner={owner} />
          ) : index === 8 ? (
            <Delivery {...props} can={can} owner={owner} />
          ) : (
            <Reports {...props} can={can} owner={owner} />
          )}
        </div>
      </main>
      {modal && (
        <Dialog
          key={modal.kind + modal.item.id}
          title={
            modal.kind === "Activity" || modal.kind === "Profile"
              ? modal.item.name
              : modal.kind
          }
          error={error}
          close={() => open("")}
        >
          <Forms {...props} {...modal} />
        </Dialog>
      )}
      {toast && !modal && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={client}>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </QueryClientProvider>,
);
