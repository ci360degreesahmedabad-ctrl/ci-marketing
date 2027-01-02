import { useState } from "react";
import {
  actions,
  companyTypes,
  day,
  stages,
} from "../../packages/shared/index";
import {
  api,
  Field,
  Form,
  useDetail,
  Waiting,
  type Page,
  type Row,
} from "./core";
import { Badge, n8nStatus } from "./sales";
import { Profile } from "./leads";
type Props = Page & { item: Row; kind: string };
const outlook = (to: string, body: string, subject = "") =>
  "https://outlook.office.com/mail/deeplink/compose?" +
  new URLSearchParams({ to, body, subject });
function Activity({ item: c, data, open, save }: Props) {
  const by = "?companyId=" + c.id;
  const detail = useDetail({
    activities: "activities" + by,
    contacts: "contacts" + by,
  });
  const [text, set] = useState(
    "Hello, would Thursday work for a short walkthrough of our presentation?",
  );
  if (!detail.data) return <Waiting query={detail} />;
  const records = detail.data.activities,
    person = detail.data.contacts.find((p) => p.email);
  return (
    <>
      <div className="line">
        <Badge stage={c.status === "declined" ? "Declined" : c.stage} />
        <span>{c.owner || "No owner"}</span>
        {data.user.role !== "member" && (
          <button onClick={() => open("Edit company", c)}>Edit</button>
        )}
      </div>
      <p>{c.notes}</p>
      <div className="row">
        <button onClick={() => open("Profile", c)}>Company profile</button>
        <button onClick={() => open("Profile", { ...c, showPeople: true })}>
          Decision makers
        </button>
        {c.presentation && (
          <a target="_blank" href={c.presentation} rel="noreferrer">
            Presentation ↗
          </a>
        )}
      </div>
      <h3>Prepare outreach</h3>
      <label>
        Message
        <textarea rows={3} value={text} onChange={(e) => set(e.target.value)} />
      </label>
      <div className="row">
        <button onClick={() => navigator.clipboard.writeText(text)}>
          Copy
        </button>
        <a
          className="btn"
          href={outlook(person?.email || "", text)}
          target="_blank"
          rel="noreferrer"
        >
          Outlook ↗
        </a>
      </div>
      <h3>Record activity</h3>
      <Form
        onSave={(b) =>
          save(
            "companies/" + c.id + "/activity",
            { ...b, version: c.version },
            "POST",
            () => open(""),
          )
        }
      >
        <div className="pair">
          <Field
            label="Activity"
            k="kind"
            options={
              c.status === "active"
                ? actions.filter((x) => x !== "Reopen")
                : ["Reopen"]
            }
          />
          <Field k="due" value={c.due} label="Next date" type="date" optional />
        </div>
        <Field label="Next action" k="title" value={c.title} optional />
        <Field label="Notes" k="note" type="area" rows={2} optional />
        <button className="primary">Save activity</button>
      </Form>
      <div className="line">
        <h3>History</h3>
        {records.some((a) => !a.undone) && (
          <button
            onClick={() =>
              save("companies/" + c.id + "/activity", {
                kind: "Undo",
                version: c.version,
              })
            }
          >
            Undo last action
          </button>
        )}
      </div>
      {records.map((r) => (
        <div key={r.id} className="rule">
          <b>
            {r.kind}
            {r.undone ? " · Undone" : ""}
          </b>{" "}
          ·{" "}
          {new Date(r.created).toLocaleString("en-GB", {
            timeZone: data.user.zone,
          })}
          <p>{r.note}</p>
        </div>
      ))}
    </>
  );
}
function Editor({ item: c, data, save, open }: Props) {
  const detail = useDetail({
    steps: "steps?campaignId=" + c.id,
    attempts: "attempts?campaignId=" + c.id,
    contacts: "contacts?id=" + c.contactId,
  });
  const owner = data.user.role === "owner",
    edit =
      owner && !c.sent && ["draft", "manual", "scheduled"].includes(c.status);
  const [changed, dirty] = useState(false);
  if (!detail.data) return <Waiting query={detail} />;
  const steps = detail.data.steps.sort((a, b) => a.position - b.position);
  const path = "campaigns/" + c.id + "/",
    current = steps[c.sent],
    person = detail.data.contacts[0];
  const manual =
    owner && c.status === "manual" && Date.parse(c.nextAt) <= Date.now();
  return (
    <>
      <div className="line">
        <h3>{person?.name}</h3>
        <em>{c.status}</em>
      </div>
      <p>
        {c.sender} → {c.recipient || "Recipient unavailable"} · {c.sent} of 3
        sent
      </p>
      {owner && c.recipient && (
        <details>
          <summary>Marketing permission for {c.channel}</summary>
          <p>
            Record an existing, explicit opt-in only. Enter a reference to the
            evidence, without personal details.
          </p>
          <Form
            onSave={(b) =>
              save("contacts/" + c.contactId + "/marketing-consent", {
                channel: c.channel,
                recipient: c.recipient,
                status: b.status,
                evidenceRef: b.evidenceRef,
              })
            }
          >
            <label>
              Decision
              <select name="status" required defaultValue="">
                <option value="">Choose a decision</option>
                <option value="granted">Documented opt-in</option>
                <option value="withdrawn">Withdraw permission</option>
              </select>
            </label>
            <label>
              Evidence reference
              <input
                name="evidenceRef"
                minLength={6}
                maxLength={180}
                required
              />
            </label>
            <button>Record permission</button>
          </Form>
        </details>
      )}
      <Form
        onSave={(b) =>
          save(path + "edit", {
            version: c.version,
            steps: steps.map((s, i) => ({
              subject: b["subject" + i] || "",
              body: b["body" + i],
            })),
          })
        }
      >
        <fieldset disabled={!edit} onChange={() => dirty(true)}>
          {steps.map((s, i) => (
            <section key={s.id}>
              <h3>
                {
                  [
                    "Day 0 · Introduction",
                    "Day 3 · Follow-up",
                    "Day 7 · Closing note",
                  ][i]
                }
              </h3>
              {c.channel === "email" && (
                <Field k={"subject" + i} value={s.subject} label="Subject" />
              )}
              <Field
                k={"body" + i}
                label="Message"
                value={s.body}
                rows={5}
                type="area"
              />
            </section>
          ))}
          {edit && <button disabled={!changed}>Save draft</button>}
        </fieldset>
      </Form>
      <div className="row">
        {owner && c.status === "draft" && (
          <button
            className="primary"
            disabled={changed || !c.recipient}
            onClick={() => save(path + "approve", { version: c.version })}
          >
            {data.integrations[c.channel]
              ? "Approve & schedule"
              : "Approve manual task"}
          </button>
        )}
        {owner &&
          ["scheduled", "manual", "draft", "sending"].includes(c.status) && (
            <button
              className="danger"
              onClick={() => save(path + "stop", { version: c.version })}
            >
              Stop
            </button>
          )}
        {owner && (
          <button onClick={() => open("Contact preferences", person)}>
            Contact preferences
          </button>
        )}
      </div>
      {manual && !changed && (
        <section>
          <h3>Manual task</h3>
          {data.demo ? (
            <p>No delivery in demo mode.</p>
          ) : (
            <div className="row">
              <button
                onClick={() =>
                  api(path + "preflight", {}, data.user.csrf)
                    .then(() => navigator.clipboard.writeText(current.body))
                    .catch((e) => alert(e.message))
                }
              >
                Copy
              </button>
              <button
                onClick={() =>
                  api(path + "preflight", {}, data.user.csrf)
                    .then(() =>
                      window.open(
                        c.channel === "email"
                          ? outlook(c.recipient, current.body, current.subject)
                          : c.channel === "whatsapp"
                            ? "https://wa.me/" +
                              String(c.recipient).replace(/\D/g, "")
                            : c.recipient,
                        "_blank",
                        "noopener,noreferrer",
                      ),
                    )
                    .catch((e) => alert(e.message))
                }
              >
                Open {c.channel} ↗
              </button>
              <button
                onClick={() => {
                  if (confirm("Did you personally send this exact step?"))
                    save(path + "confirm", { sent: c.sent, confirmed: true });
                }}
              >
                Confirm sent
              </button>
            </div>
          )}
        </section>
      )}
      {detail.data.attempts.map((a) => (
        <p key={a.id}>
          Step {a.stepNo + 1} · {a.state} · {a.receipt || "No receipt"}
        </p>
      ))}
    </>
  );
}
function Code({ code, note }: { code: string; note: string }) {
  return (
    <>
      <p>{note}</p>
      <p className="pre">{code}</p>
      <button onClick={() => navigator.clipboard.writeText(code)}>
        Copy code
      </button>
    </>
  );
}
export function Forms(props: Props) {
  const { item: r, kind, data, save, go } = props;
  const [evening, toggle] = useState(false);
  const owner = data.user.role === "owner",
    id = r.id,
    table = r.table;
  const field = (
    k: string,
    label: string,
    type = "text",
    optional = false,
    value = r[k],
  ) => (
    <Field
      key={k}
      k={k}
      label={label}
      value={value}
      type={type}
      optional={optional}
    />
  );
  function crud(route: string, children: React.ReactNode, remove = true) {
    const path = route + (id ? "/" + id : "");
    return (
      <Form
        onSave={(b) =>
          save(
            path,
            {
              ...b,
              version: r.version,
              ...(route === "contacts" && !id
                ? { companyId: r.companyId }
                : {}),
            },
            id ? "PATCH" : "POST",
          )
        }
      >
        {children}
        <div className="row bottom">
          <button className="primary">
            {route === "contacts" ? "Verify & save" : "Save"}
          </button>
          {id && remove && (
            <button
              className="danger"
              type="button"
              onClick={() => {
                if (confirm("Confirm this change?"))
                  save(
                    path + (route === "companies" ? "/archive" : ""),
                    { version: r.version },
                    route === "companies" ? "POST" : "DELETE",
                  );
              }}
            >
              {route === "companies" ? "Archive" : "Delete"}
            </button>
          )}
        </div>
      </Form>
    );
  }
  const price = (
    <div className="pair">
      {field("amount", "Amount", "number", false, r.amount || 0)}
      {field("currency", "Currency", "text", false, r.currency || "USD")}
    </div>
  );
  switch (kind) {
    case "Activity":
      return <Activity {...props} />;
    case "Profile":
      return <Profile {...props} />;
    case "Read":
      return (
        <>
          <h2>{r.title}</h2>
          <p>{r.body}</p>
          {r.url && (
            <a href={r.url} target="_blank" rel="noreferrer">
              Open source
            </a>
          )}
        </>
      );
    case "Add company":
    case "Edit company":
      return crud(
        "companies",
        <>
          <div className="pair">
            <Field
              k="companyType"
              label="Type"
              value={r.companyType || "B2B"}
              options={[...companyTypes]}
            />
            {field("name", "Company name")}
          </div>
          <div className="pair">
            {field("sector", "Sector", "text", true)}
            {field("city", "City", "text", true)}
          </div>
          <div className="pair">
            {field("domain", "Website, starting https://", "text", true)}
            {field("decisionMaker", "Decision maker", "text", true)}
          </div>
          <div className="pair">
            {field("decisionMakerRole", "Their role", "text", true)}
            {field("publishedEmail", "Published email", "email", true)}
          </div>
          <div className="pair">
            {field("publishedPhone", "Published phone", "tel", true)}
            {field("turnover", "Turnover, with the year", "text", true)}
          </div>
          <div className="pair">
            {field("funding", "Funding", "text", true)}
            {field("serviceToOffer", "Service to offer", "text", true)}
          </div>
          <div className="pair">
            {field("monthlyFee", "Fee a month (₹)", "number", true)}
            {field("contractMonths", "Months", "number", true)}
          </div>
          <div className="pair">
            {field("firstContactOn", "First contact on", "date", true)}
            <Field
              k="stage"
              label="Stage"
              value={r.stage || "Suspect"}
              options={[...stages]}
            />
          </div>
          <div className="pair">
            <Field
              k="repId"
              label="Owner"
              optional
              value={r.repId}
              options={[{ id: "", name: "Unassigned" }, ...data.reps]}
            />
            {field("title", "Next step", "text", true)}
          </div>
          <div className="pair">
            {field("amount", "Amount", "number", false, r.amount || 0)}
            {field("currency", "Currency", "text", false, r.currency || "INR")}
          </div>
          {field("presentation", "Presentation HTTPS link", "url", true)}
          {field("notes", "Notes", "area", true)}
        </>,
      );
    case "Add contact":
    case "Edit contact":
      return crud(
        "contacts",
        <>
          {field("name", "Full name")}
          <div className="pair">
            {field("role", "Role")}
            {field("designation", "Designation", "text", true)}
          </div>
          {field("email", "Business email", "email", true)}
          {field("phone", "Office phone", "tel", true)}
          {field("linkedin", "Individual LinkedIn URL", "url", true)}
          <p>
            Verify contact details before saving. Existing draft or scheduled
            outreach for this contact will stop.
          </p>
        </>,
        false,
      );
    case "Write with Claude":
      return (
        <Form
          onSave={(b) =>
            save("campaigns/generate", { ...b, contactId: r.id }, "POST", () =>
              go("outreach"),
            )
          }
        >
          <h2>
            {r.name} · {r.role}
          </h2>
          {data.demo && <em>Fixture drafts · no Claude request</em>}
          {field("offer", "Offer")}
          {field("tone", "Tone", "text", false, "Professional")}
          {field("sender", "Sender", "text", false, data.user.email)}
          {field("cta", "Call to action")}
          <button className="primary">Generate drafts</button>
        </Form>
      );
    case "Email sequence":
    case "LinkedIn sequence":
      return <Editor {...props} />;
    case "Contact preferences":
      return (
        <>
          <h3>{r.name}</h3>
          <p>
            Replies and opt-outs stop both channels. Erasure anonymizes this
            contact and their sequences while retaining suppression hashes.
          </p>
          <div className="row">
            {["replied", "opted out", "erase"].map((kind) => (
              <button
                key={kind}
                className="danger"
                onClick={() => {
                  if (confirm("Confirm " + kind + " for " + r.name + "?"))
                    save(
                      "contacts/" +
                        r.id +
                        (kind === "erase" ? "/erase" : "/event"),
                      { kind },
                    );
                }}
              >
                {kind}
              </button>
            ))}
          </div>
        </>
      );
    case "Add rep":
    case "Edit rep":
      return crud(table, field("name", "Sales rep"));
    case "Add service":
    case "Edit service":
      return crud(
        table,
        <>
          {field("name", "Service name")}
          {price}
        </>,
      );
    case "Invite":
      return (
        <Form onSave={(b) => save("team/invite", b)}>
          {field("email", "Email", "email")}
          <Field label="Role" k="role" options={["member", "editor"]} />
          <button className="primary">Create invitation</button>
        </Form>
      );
    case "Invitation code":
      return (
        <Code
          code={r.token}
          note="Valid for 48 hours. Send it privately. Your teammate opens this site, chooses Join with invitation, and sets their own password."
        />
      );
    case "Reset code":
      return (
        <Code
          code={r.reset}
          note="Valid for 30 minutes. Send it privately. Your teammate opens this site, chooses Confirm code, and enters it with a new password."
        />
      );
    case "Settings":
      return (
        <>
          <h3>
            {data.user.name} ·{" "}
            {data.user.superAdmin ? "super admin" : data.user.role}
          </h3>
          {data.user.memberships.map((m: Row) => (
            <button
              key={m.id}
              disabled={m.id === data.user.w}
              onClick={() =>
                save("workspaces/" + m.id, {}, "POST", () =>
                  location.assign("/"),
                )
              }
            >
              {m.name}
            </button>
          ))}
          {owner && (
            <>
              <Form
                onSave={(b) => {
                  if (confirm("Save settings and purge older audit history?"))
                    save("settings", b);
                }}
              >
                <Field
                  k="zone"
                  label="Workspace time zone"
                  value={data.user.zone}
                />
                <Field
                  k="retentionDays"
                  label="Audit retention in days"
                  value={data.user.retentionDays}
                  type="number"
                />
                <button className="primary">Save settings</button>
              </Form>
              <a href="/api/v1/privacy" download="workspace.json">
                Export workspace CRM data
              </a>
              <h3>Integrations</h3>
              {["ai", "email", "linkedin", "whatsapp"].map((k) => (
                <p key={k}>
                  {k} · {data.integrations[k] ? "Enabled" : "Offline"}
                </p>
              ))}
              <p>n8n · {n8nStatus(data.integrations.n8n)}</p>
            </>
          )}
        </>
      );
    case "Help":
      return (
        <>
          <h3>Manage your pipeline</h3>
          <p>
            Choose a company to log a call or plan a follow-up. Open its
            decision makers to verify a contact and draft a sequence. A company
            goes cold after seven days without activity.
          </p>
          <p>
            Salesperson filters only change the view. Dates use {data.user.zone}
            .
          </p>
          {data.demo && <em>Demo · fictional records, no outbound delivery</em>}
        </>
      );
    case "WhatsApp action list": {
      const text =
        (evening ? "Evening review" : "Morning priorities") +
        " · " +
        day(data.user.zone) +
        "\n" +
        r.list
          .filter((c: Row) =>
            evening
              ? c.lastAt &&
                day(data.user.zone, new Date(c.lastAt)) === day(data.user.zone)
              : c.queue,
          )
          .map((c: Row) =>
            [c.owner, c.name, c.title, c.due].filter(Boolean).join(" · "),
          )
          .join("\n");
      return (
        <>
          <div className="row">
            <button onClick={() => toggle(false)}>Morning</button>
            <button onClick={() => toggle(true)}>Evening</button>
          </div>
          <p className="pre">{text}</p>
          <button onClick={() => navigator.clipboard.writeText(text)}>
            Copy list
          </button>
          {!data.demo && (
            <a
              className="btn"
              href={"https://wa.me/?text=" + encodeURIComponent(text)}
              target="_blank"
              rel="noreferrer"
            >
              Open WhatsApp
            </a>
          )}
        </>
      );
    }
    default:
      return crud(
        table,
        <>
          {field("title", "Title")}
          <div className="pair">
            {field("category", "Category")}
            {field(
              "posted",
              "Date",
              "date",
              false,
              r.posted || day(data.user.zone),
            )}
          </div>
          {field("body", "Content", "area")}
          {field("url", "HTTPS link", "url", true)}
        </>,
      );
  }
}
