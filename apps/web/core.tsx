import React, { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Layers3, X } from "lucide-react";
import { defaultProductName } from "../../packages/shared/index";
export type Row = Record<string, any>;
export type Data = {
  user: Row;
  brand: string;
  demo: boolean;
  companies: Row[];
  news: Row[];
  resources: Row[];
  reps: Row[];
  prices: Row[];
  campaigns: Row[];
  team: { members: Row[]; invites: Row[] };
  runs: Row[];
  leads: Row[];
  rules: Row;
  integrations: Row;
};
export type Page = {
  data: Data;
  open: (kind: string, item?: Row) => void;
  go: (path: string) => void;
  save: (
    path: string,
    body?: Row,
    method?: string,
    after?: (value: Row) => void,
  ) => void;
};
export async function api(
  path: string,
  body?: Row,
  csrf = "",
  method = body ? "POST" : "GET",
) {
  const res = await fetch("/api/v1/" + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Astra": "1",
      "X-CSRF": csrf,
      ...(path==="discovery" && method==="POST" ? {"Idempotency-Key":crypto.randomUUID()} : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const out = await res.json();
  if (!res.ok) throw new Error(out.error || "Request failed");
  return out;
}
// Rows for one open record. Never cached, so forms always start from fresh data.
export function useDetail(paths: Record<string, string>) {
  return useQuery({
    queryKey: ["detail", ...Object.values(paths)],
    queryFn: async () =>
      Object.fromEntries(
        await Promise.all(
          Object.entries(paths).map(async ([k, path]) => [k, await api(path)]),
        ),
      ) as Record<string, Row[]>,
    gcTime: 0,
  });
}
export function Waiting({ query }: { query: ReturnType<typeof useDetail> }) {
  return query.error ? (
    <div className="error" role="alert">
      {query.error.message}{" "}
      <button onClick={() => query.refetch()}>Retry</button>
    </div>
  ) : (
    <p role="status" className="waiting">
      Loading…
    </p>
  );
}
export function Logo({ brand }: { brand: string }) {
  return (
    <div className="logo">
      <Layers3 size={31} />
      {brand === defaultProductName ? (
        <span className="wordmark">
          CI360Degrees{" "}
          <span>Marketing Automation</span>
        </span>
      ) : (
        <span>{brand}</span>
      )}
    </div>
  );
}
export const initials = (s: string) => s.slice(0, 2).toUpperCase();
export const cash = (n: number, currency = "USD") =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(n);
export function totals(rows: Row[]) {
  const sums = new Map<string, bigint>();
  for (const r of rows)
    sums.set(
      r.currency,
      (sums.get(r.currency) || 0n) + BigInt(String(r.amount).replace(".", "")),
    );
  return (
    [...sums]
      .map(([currency, v]) => cash(Number(v) / 100, currency))
      .join(" · ") || "—"
  );
}
export const fields = (form: HTMLFormElement) =>
  Object.fromEntries(new FormData(form)) as Record<string, string>;
export function Form({
  children,
  onSave,
}: {
  children: React.ReactNode;
  onSave: (b: Record<string, string>) => void;
}) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave(fields(e.currentTarget));
      }}
    >
      {children}
    </form>
  );
}
export function Field({
  label,
  k,
  value = "",
  type = "text",
  optional = false,
  options,
  placeholder,
  rows = 4,
}: {
  label: string;
  k: string;
  value?: any;
  type?: string;
  optional?: boolean;
  options?: (string | Row)[];
  placeholder?: string;
  rows?: number;
}) {
  const common = { name: k, defaultValue: value ?? "", required: !optional };
  return (
    <label>
      {label}
      {options ? (
        <select {...common}>
          {options.map((o) =>
            typeof o === "string" ? (
              <option key={o}>{o}</option>
            ) : (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ),
          )}
        </select>
      ) : type === "area" ? (
        <textarea {...common} rows={rows} placeholder={placeholder} />
      ) : (
        <input
          {...common}
          type={type}
          step={type === "number" ? "0.01" : undefined}
          min={type === "number" ? 0 : undefined}
          minLength={type === "password" ? 12 : undefined}
          placeholder={placeholder}
        />
      )}
    </label>
  );
}
export function Dialog({
  children,
  title,
  close,
  error,
}: {
  children: React.ReactNode;
  title: string;
  close: () => void;
  error: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={close}>
      <div className="line">
        <h2>{title}</h2>
        <button aria-label="Close" onClick={close}>
          <X /> Close
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {children}
    </dialog>
  );
}
export function Auth({ config, reload }: { config: Row; reload: () => void }) {
  const [mode, set] = useState("Sign in"),
    [notice, msg] = useState(""),
    [busy, setBusy] = useState(false);
  async function submit(path: string, b: Row) {
    setBusy(true);
    msg("");
    try {
      const result = await api("auth/" + path, b);
      if (result.csrf) reload();
      else {
        msg(result.message);
        set("Sign in");
      }
    } catch (e) {
      msg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="auth">
      <div>
        <Logo brand={config.brand} />
        <section>
          <h1>{mode}</h1>
          <p>
            Prospect Desk ·{" "}
            {config.demo ? "Demo environment" : "Workspace access"}
          </p>
          <Form
            key={mode}
            onSave={(b) => {
              if (!b.invite) delete b.invite;
              if (!b.password) delete b.password;
              submit(
                (
                  {
                    "Sign in": "login",
                    "Join with invitation": "join",
                    "Create workspace": "signup",
                    "Request code": "request",
                    "Confirm code": "confirm",
                  } as Row
                )[mode],
                b,
              );
            }}
          >
            {mode !== "Confirm code" && (
              <Field k="email" type="email" label="Email" />
            )}
            {mode === "Create workspace" && (
              <>
                <Field label="Workspace" k="workspace" />
                <Field
                  k="zone"
                  label="Time zone"
                  value={Intl.DateTimeFormat().resolvedOptions().timeZone}
                />
              </>
            )}
            {mode === "Join with invitation" && (
              <Field label="Invitation code" k="invite" />
            )}
            {mode === "Confirm code" && (
              <Field label="Verification or reset code" k="token" />
            )}
            {mode === "Request code" ? (
              <Field label="Purpose" k="kind" options={["reset", "verify"]} />
            ) : (
              <Field
                label={
                  mode === "Confirm code"
                    ? "New password for reset only"
                    : "Password · 12 characters minimum"
                }
                k="password"
                type="password"
                optional={mode === "Confirm code"}
              />
            )}
            {mode === "Sign in" && (
              <details>
                <summary>Have an account and an invitation?</summary>
                <Field label="Invitation code" k="invite" optional />
              </details>
            )}
            <button disabled={busy} className="primary">
              {mode}
            </button>
          </Form>
          {notice && <p role="alert">{notice}</p>}
          {config.demo && (
            <button
              disabled={busy}
              className="demo"
              onClick={() => submit("demo", {})}
            >
              Explore demo workspace →
            </button>
          )}
          <div className="row">
            {[
              "Sign in",
              "Join with invitation",
              ...(config.signup ? ["Create workspace", "Request code"] : []),
              "Confirm code",
            ]
              .filter((x) => x !== mode)
              .map((x) => (
                <button
                  key={x}
                  className="link"
                  onClick={() => {
                    set(x);
                    msg("");
                  }}
                >
                  {x}
                </button>
              ))}
          </div>
        </section>
      </div>
    </main>
  );
}
