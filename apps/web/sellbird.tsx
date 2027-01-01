import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Plus, Radio, RefreshCw, SquarePen } from "lucide-react";
import {
  salesSkillCategories,
  sellbirdEventTypes,
  teamFollowupChannels,
} from "../../packages/shared/index";
import { api, type Page, type Row } from "./core";

type SkillRow = {
  id: string;
  slug: string;
  title: string;
  category: string;
  agentScope: string;
  body: string;
  active: boolean;
  version: number;
  updatedAt?: string;
};

type FeedRow = {
  id: string;
  deliveryId: string;
  eventType: string;
  personEmail: string;
  personName: string;
  companyName: string;
  stage: string;
  source: string;
  summary: string;
  needsReview: boolean;
  status: string;
  enquiryId: string | null;
  companyId: string | null;
  occurredAt: string;
};

type SellbirdDashboardData = {
  skills: SkillRow[];
  feed: FeedRow[];
  summary: {
    activeSkills: number;
    totalSkills: number;
    totalEvents: number;
    leadsFromFeed: number;
    repliesNeedingReview: number;
    meetingsBooked: number;
  };
  webhookPath: string;
  webhookConfigured: boolean;
  n8nFeedReady?: boolean;
};

export function SellbirdPanel({
  role,
  save,
}: {
  role: string;
  save: Page["save"];
}) {
  const qc = useQueryClient();
  const canEdit = role === "owner" || role === "editor";
  const isOwner = role === "owner";

  const query = useQuery<SellbirdDashboardData>({
    queryKey: ["sellbird-dashboard"],
    queryFn: () => api("sellbird/dashboard"),
  });

  const [eventType, setEventType] =
    useState<(typeof sellbirdEventTypes)[number]>("lead.created");
  const [simCompany, setSimCompany] = useState("");
  const [simNote, setSimNote] = useState("");
  const [statusMsg, setStatusMsg] = useState("");

  const [followupTarget, setFollowupTarget] = useState<FeedRow | null>(null);
  const [fuChannel, setFuChannel] =
    useState<(typeof teamFollowupChannels)[number]>("call");
  const [fuOutcome, setFuOutcome] = useState("");
  const [fuNextDate, setFuNextDate] = useState("");

  const [editing, setEditing] = useState<SkillRow | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editScope, setEditScope] = useState("");
  const [editBody, setEditBody] = useState("");
  const [editActive, setEditActive] = useState(true);

  const [adding, setAdding] = useState(false);
  const [newSlug, setNewSlug] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newCategory, setNewCategory] =
    useState<(typeof salesSkillCategories)[number]>("sales_methodology");
  const [newScope, setNewScope] = useState("writer,handler");
  const [newBody, setNewBody] = useState("");

  function refresh() {
    void qc.invalidateQueries({ queryKey: ["sellbird-dashboard"] });
  }

  function startEdit(sk: SkillRow) {
    setAdding(false);
    setEditing(sk);
    setEditTitle(sk.title);
    setEditScope(sk.agentScope);
    setEditBody(sk.body);
    setEditActive(sk.active);
    setStatusMsg("");
  }

  function triggerViaN8n() {
    setStatusMsg("");
    save(
      "sellbird/feed/trigger-n8n",
      {
        type: eventType,
        ...(simCompany.trim() ? { companyName: simCompany.trim() } : {}),
        ...(simNote.trim() ? { note: simNote.trim() } : {}),
      },
      "POST",
      (res: Row) => {
        const inner = (res.result || {}) as Row;
        setSimCompany("");
        setSimNote("");
        setStatusMsg(
          inner.summary
            ? `Triggered via n8n: ${String(inner.summary)}`
            : `Triggered ${eventType} via n8n workflow.`,
        );
        refresh();
      },
    );
  }

  function saveFollowup() {
    if (!followupTarget || !fuOutcome.trim()) return;
    setStatusMsg("");
    save(
      `sellbird/feed/${followupTarget.id}/followup`,
      {
        channel: fuChannel,
        outcome: fuOutcome.trim(),
        ...(fuNextDate ? { nextFollowUp: fuNextDate } : {}),
        markReviewed: true,
      },
      "POST",
      (res: Row) => {
        setStatusMsg(
          res.summary
            ? `Logged: ${String(res.summary)}`
            : "Follow-up update saved.",
        );
        setFollowupTarget(null);
        setFuOutcome("");
        setFuNextDate("");
        refresh();
      },
    );
  }

  function simulateEvent() {
    setStatusMsg("");
    save(
      "sellbird/feed/simulate",
      {
        type: eventType,
        ...(simCompany.trim() ? { companyName: simCompany.trim() } : {}),
        ...(simNote.trim() ? { note: simNote.trim() } : {}),
      },
      "POST",
      (res: Row) => {
        setSimCompany("");
        setSimNote("");
        setStatusMsg(
          res.summary
            ? `Recorded: ${String(res.summary)}`
            : `Recorded ${eventType} event.`,
        );
        refresh();
      },
    );
  }

  function saveSkillEdit() {
    if (!editing) return;
    setStatusMsg("");
    save(
      `sellbird/skills/${editing.id}`,
      {
        title: editTitle.trim(),
        agentScope: editScope.trim(),
        body: editBody.trim(),
        active: editActive,
        version: editing.version,
      },
      "PUT",
      () => {
        setStatusMsg(`Updated skill "${editTitle.trim()}".`);
        setEditing(null);
        refresh();
      },
    );
  }

  function createSkill() {
    setStatusMsg("");
    save(
      "sellbird/skills",
      {
        slug: newSlug.trim(),
        title: newTitle.trim(),
        category: newCategory,
        agentScope: newScope.trim(),
        body: newBody.trim(),
        active: true,
      },
      "POST",
      () => {
        setStatusMsg(`Created skill "${newTitle.trim()}".`);
        setAdding(false);
        setNewSlug("");
        setNewTitle("");
        setNewBody("");
        refresh();
      },
    );
  }

  if (query.error) {
    return (
      <section>
        <h2>Sales skills &amp; live data feed</h2>
        <p className="error" role="alert">
          {query.error.message}
        </p>
      </section>
    );
  }

  const d = query.data;

  return (
    <div className="split">
      <section>
        <div className="line">
          <div>
            <h2>
              <Radio size={18} /> Live sales data feed
            </h2>
            <p>
              Inbound Sellbird webhook events (leads, replies, meetings, stage
              changes) flow straight into this workspace.
            </p>
          </div>
          <div className="row">
            <span className="pill">
              {d?.webhookConfigured ? "HMAC webhook active" : "Fixture mode"}
            </span>
            <button
              type="button"
              onClick={refresh}
              aria-label="Refresh sales feed"
            >
              <RefreshCw size={14} /> Refresh
            </button>
          </div>
        </div>

        {d && (
          <>
            <p>
              <small>
                Webhook: <code>POST {d.webhookPath}</code> ·{" "}
                <b>{d.summary.totalEvents}</b> events ·{" "}
                <b>{d.summary.leadsFromFeed}</b> leads ·{" "}
                <b>{d.summary.repliesNeedingReview}</b> replies to review ·{" "}
                <b>{d.summary.meetingsBooked}</b> meetings
              </small>
            </p>

            {canEdit && (
              <div className="row" style={{ flexWrap: "wrap", marginTop: 8 }}>
                <select
                  aria-label="Feed event type"
                  value={eventType}
                  onChange={(e) =>
                    setEventType(
                      e.target.value as (typeof sellbirdEventTypes)[number],
                    )
                  }
                >
                  {sellbirdEventTypes.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
                <input
                  aria-label="Company name for test event"
                  placeholder="Company (optional)"
                  value={simCompany}
                  onChange={(e) => setSimCompany(e.target.value)}
                />
                <input
                  aria-label="Note for test event"
                  placeholder="Signal or note (optional)"
                  value={simNote}
                  onChange={(e) => setSimNote(e.target.value)}
                />
                <button type="button" onClick={simulateEvent}>
                  Feed test event
                </button>
                {d.n8nFeedReady && (
                  <button type="button" onClick={triggerViaN8n}>
                    Run n8n workflow
                  </button>
                )}
              </div>
            )}

            {statusMsg && <p role="status">{statusMsg}</p>}

            {followupTarget && (
              <div className="rule" style={{ paddingTop: 10, marginTop: 8 }}>
                <p>
                  <b>
                    Log team follow-up for{" "}
                    {followupTarget.companyName ||
                      followupTarget.personName ||
                      "lead"}
                  </b>
                </p>
                <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
                  <select
                    aria-label="Follow-up channel"
                    value={fuChannel}
                    onChange={(e) =>
                      setFuChannel(
                        e.target.value as (typeof teamFollowupChannels)[number],
                      )
                    }
                  >
                    {teamFollowupChannels.map((ch) => (
                      <option key={ch} value={ch}>
                        {ch === "whatsapp"
                          ? "WhatsApp"
                          : ch.charAt(0).toUpperCase() + ch.slice(1)}
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label="Follow-up outcome"
                    placeholder="Call / WhatsApp / Email update..."
                    value={fuOutcome}
                    onChange={(e) => setFuOutcome(e.target.value)}
                  />
                  <input
                    aria-label="Next follow-up date"
                    type="date"
                    value={fuNextDate}
                    onChange={(e) => setFuNextDate(e.target.value)}
                  />
                  <button type="button" onClick={saveFollowup}>
                    Save update
                  </button>
                  <button
                    type="button"
                    onClick={() => setFollowupTarget(null)}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {!d.feed.length ? (
              <p>
                No feed events yet. Send a signed webhook to{" "}
                <code>{d.webhookPath}</code> or click <b>Feed test event</b>{" "}
                above.
              </p>
            ) : (
              <div>
                {d.feed.slice(0, 8).map((ev) => (
                  <div className="line rule" key={ev.id}>
                    <div>
                      <div className="row">
                        <span className="pill">{ev.eventType}</span>
                        {ev.needsReview && (
                          <span className="pill">Needs review</span>
                        )}
                        <b>{ev.companyName || ev.personName || "Workspace"}</b>
                      </div>
                      <p>{ev.summary}</p>
                    </div>
                    <div className="row">
                      <small>
                        {new Date(ev.occurredAt).toLocaleString(undefined, {
                          month: "short",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </small>
                      <button
                        type="button"
                        onClick={() => {
                          setFollowupTarget(ev);
                          setFuOutcome("");
                        }}
                      >
                        Log follow-up
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <details style={{ marginTop: 12 }}>
              <summary>Website enquiry webhook setup</summary>
              <p>
                <small>
                  Point your website backend form handler to{" "}
                  <code>POST {window.location.origin}/intake/forms</code>{" "}
                  (using a Form Binding secret created under{" "}
                  <b>Enquiries → Bindings</b>) or send signed n8n/Sellbird
                  events to{" "}
                  <code>
                    POST {window.location.origin}
                    {d.webhookPath}
                  </code>
                  . Keep secrets on your server — never in browser JS.
                </small>
              </p>
            </details>
          </>
        )}
        {!d && <p role="status">Loading sales feed…</p>}
      </section>

      <section>
        <div className="line">
          <div>
            <h2>
              <BookOpen size={18} /> Sales playbook skills
            </h2>
            <p>
              Editable Markdown playbooks guiding outreach drafting, signal
              research, qualification, and objection handling.
            </p>
          </div>
          <div className="row">
            {d && (
              <span className="pill">
                {d.summary.activeSkills}/{d.summary.totalSkills} active
              </span>
            )}
            {isOwner && (
              <button
                type="button"
                onClick={() => {
                  setEditing(null);
                  setAdding((v) => !v);
                }}
              >
                <Plus size={14} /> New skill
              </button>
            )}
          </div>
        </div>

        {adding && isOwner && (
          <div className="rule" style={{ paddingTop: 10 }}>
            <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
              <input
                aria-label="Skill slug"
                placeholder="slug (e.g. agency-audit)"
                value={newSlug}
                onChange={(e) => setNewSlug(e.target.value)}
              />
              <input
                aria-label="Skill title"
                placeholder="Skill title"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
              />
              <select
                aria-label="Skill category"
                value={newCategory}
                onChange={(e) =>
                  setNewCategory(
                    e.target.value as (typeof salesSkillCategories)[number],
                  )
                }
              >
                {salesSkillCategories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
              <input
                aria-label="Agent scopes"
                placeholder="writer,handler"
                value={newScope}
                onChange={(e) => setNewScope(e.target.value)}
              />
            </div>
            <textarea
              aria-label="Skill playbook markdown"
              rows={4}
              style={{ width: "100%", marginTop: 8 }}
              placeholder="Write your Markdown playbook rules…"
              value={newBody}
              onChange={(e) => setNewBody(e.target.value)}
            />
            <div className="row" style={{ marginTop: 8 }}>
              <button type="button" onClick={createSkill}>
                Save skill
              </button>
              <button type="button" onClick={() => setAdding(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {editing && canEdit && (
          <div className="rule" style={{ paddingTop: 10 }}>
            <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
              <input
                aria-label="Edit skill title"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
              />
              <input
                aria-label="Edit agent scopes"
                value={editScope}
                onChange={(e) => setEditScope(e.target.value)}
              />
              <label className="row">
                <input
                  type="checkbox"
                  checked={editActive}
                  onChange={(e) => setEditActive(e.target.checked)}
                />
                Active
              </label>
            </div>
            <textarea
              aria-label="Edit skill markdown"
              rows={5}
              style={{ width: "100%", marginTop: 8 }}
              value={editBody}
              onChange={(e) => setEditBody(e.target.value)}
            />
            <div className="row" style={{ marginTop: 8 }}>
              <button type="button" onClick={saveSkillEdit}>
                Save changes
              </button>
              <button type="button" onClick={() => setEditing(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {d ? (
          <div>
            {d.skills.map((sk) => (
              <div className="line rule" key={sk.id}>
                <div>
                  <div className="row">
                    <b>{sk.title}</b>
                    <span className="pill">
                      {sk.active ? "Active" : "Paused"}
                    </span>
                    <small>{sk.agentScope}</small>
                  </div>
                  <p>
                    {sk.body
                      .split("\n")
                      .find((l) => l.trim() && !l.startsWith("#")) || sk.slug}
                  </p>
                </div>
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => startEdit(sk)}
                    aria-label={`Edit ${sk.title}`}
                  >
                    <SquarePen size={14} /> Edit
                  </button>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p role="status">Loading skills…</p>
        )}
      </section>
    </div>
  );
}
