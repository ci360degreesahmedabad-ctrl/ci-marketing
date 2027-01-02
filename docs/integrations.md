# Connecting services

Use a dedicated environment with real data only after testing. Store configuration in an external secret store. The server uses environment variables. Recreate API and worker after changes. Keep live features disabled in demo and CI.

## Accounts

Email is optional. Without it, see Super admin in the [README](../README.md).

Configure ACCOUNT_RELAY with your trusted HTTPS notification endpoint and ACCOUNT_KEY with its bearer secret. Accept JSON with email, kind (verify, reset, invite) and token. Deliver only to the supplied mailbox, never log the token, and return 2xx after accepting. Users enter the 30-minute verification or reset code under Confirm code. Invited users sign in with the invitation code within 48 hours using the matching verified account. New users first create and verify an account. A delivery outage may require a new code or invite.

## Research

Set CLAUDE_KEY and CLAUDE_MODEL for an authorized Anthropic Messages API project. Configure ALLOWED_HOSTS as comma-separated exact lower-case domain names, without spaces, after obtaining permission to read the pages. Enable ALLOW_PAID=true only once a budget is approved. MAX_AI_CALLS is the per-workspace UTC daily request limit. Also configure a spend limit with the provider. Enter exact approved HTTPS pages under AI leads. The worker checks DNS and robots rules, restricts same-origin redirects, bounds response sizes and deadlines, and validates returned facts against page text with field confidence scores (`0–100`) and UTC `observedAt` timestamps. Review identity, ownership and competing identity conflicts (`identityConflict`) before promoting results; competing matches never auto-add. Deduplicated domains preserve every source URL and timestamp in `candidate_sources` and never overwrite manually corrected facts (`PATCH /api/v1/facts/:id` sets `manualOverride=1`). Genuine inbound enquiries scored via `POST /api/v1/enquiries/:id/qualify` always remain visible regardless of score. Auto-add is off by default. Leads without valid evidence are dropped. A failed source is tried up to three times while finished sources are kept, so a retry does not pay for them again. After the last try, or once the daily AI limit is reached, the run completes with the sources that worked and names the problem under Run history. It fails only when no source worked. Inspect runs and the jobs table for failed leases. After correcting the cause, schedule the next day or requeue only the failed workspace job using a controlled maintenance transaction.

## Orchestration

Select an import target from the repository root after installing dependencies. Each template is inactive. The API must be reachable from the machine or container running n8n.

| Setup | Import files | CRM address used by the HTTP nodes |
| --- | --- | --- |
| API and n8n on the same Windows host | Run `node n8n/prepare.mjs native` and use the three files in `.local/n8n/native/` | `http://127.0.0.1:4180` |
| Docker Compose | Run `docker compose --profile automation up -d` and use the three JSON files in `n8n/` | `http://api:4180` |

Set `N8N_URL` to the browser-facing editor URL (locally `http://127.0.0.1:5678`). Use a URL without credentials, query or fragment. The API checks `/healthz/readiness` at `N8N_INTERNAL_URL`, defaulting to the editor on a native host and `http://n8n:5678` in Compose. Server readiness alone cannot confirm publication or credentials. The dashboard's owner controls invoke CRM actions directly. The delivery check can send one approved message when live delivery is enabled.

1. Get the workspace ID from `GET /api/v1/workspaces`. For multiple workspaces, set `N8N_WORKSPACE_PATHS=true` and generate each set with `node n8n/prepare.mjs native WORKSPACE_UUID` or `node n8n/prepare.mjs docker WORKSPACE_UUID`. Use the generated subdirectory for that workspace. These copies have separate credential references and webhook paths. Update existing provider routes when switching modes.
2. Generate a different random bearer secret (32–256 characters) for each workspace and scope. In the API's `MACHINE_KEYS` JSON, store the SHA-256 hex digest of each raw secret without its Bearer prefix. Invalid configuration or reused digests disable machine authentication. Restart the API after configuration changes.

```json
[
  {"workspace":"WORKSPACE_UUID","scope":"search","digest":"SEARCH_SHA256_HEX"},
  {"workspace":"WORKSPACE_UUID","scope":"delivery","digest":"DELIVERY_SHA256_HEX"},
  {"workspace":"WORKSPACE_UUID","scope":"events","digest":"EVENTS_SHA256_HEX"}
]
```

3. In each workflow, bind the API node to its own Header Auth credential with name `Authorization` and value `Bearer RAW_SECRET`. The events trigger needs a fourth, separate provider header credential. Keep all secrets out of workflow files. For an existing installation, back up each workflow and update its existing nodes in place. Avoid publishing duplicate schedules or competing webhooks.
4. Configure the trusted gateway to verify provider signatures and POST normalized JSON to `/webhook/astra-events` or `/webhook/astra-events-WORKSPACE_UUID` in workspace mode. Use HTTPS outside local development or the private Compose network. Send only `eventKey`, `contactId`, `kind` and applicable `attemptId` and `receipt` as described below. Exclude message content. A successful response waits for CRM acceptance, duplicate detection or reconciliation. For transient failures the gateway should retry with the same event key. Check validation and credentials before replaying persistent failures.
5. Test in staging with demo mode and external delivery disabled. Verify unauthenticated callbacks are refused, a synthetic reply is accepted once and replay returns `duplicate: true`. Check the search queue with the worker running and confirm the demo delivery response is `claimed: false`. The two schedules run every 15 minutes once published. HTTP requests stop after 30 seconds, reject redirects and never retry a delivery automatically. Reconcile uncertain attempts with the provider before taking action.

### Sellbird feed

The optional fourth workflow signs normalized events for one workspace. The API checks the signature and records the event before the dashboard reports success. Keep the public webhook closed until the header credential is in place.

1. Run `node n8n/prepare.mjs native WORKSPACE_UUID` or substitute `docker`. Use the **sellbird-feed.json** file in the generated directory. Its webhook and API destination both include the workspace ID. For the Sellbird feed this suffix is always required, independent of `N8N_WORKSPACE_PATHS`.
2. Set `N8N_SELLBIRD_KEYS` in the API secret store to a JSON array. Use one entry of the form `{"workspace":"WORKSPACE_UUID","token":"RANDOM_HEADER_TOKEN","secret":"RANDOM_HMAC_SECRET"}` per workspace. Generate two independent 32-byte random values encoded as hex for each entry. Use a distinct value for every field across workspaces. Never paste real values in a workflow JSON file.
3. On **Receive Lead Feed** bind a Header Auth credential named `X-Sellbird-Key` with the matching token as its value. On **Sign HMAC-SHA256** bind a Crypto credential with the matching HMAC secret. Use an n8n release with Crypto node v2. Set the editor and internal URL as described above. The dashboard will hide this action without a valid workspace entry and server URL.
4. The old `SELLBIRD_WEBHOOK_SECRET` is for direct provider intake when the key list is empty. Configuring the list switches intake to workspace-specific keys. Account for **every** active direct sender before migrating, and update the sender's signing secret in the same change window.
5. Back up the existing workflow before replacing it. Retire the old unauthenticated route, switch trusted senders to `POST /webhook/ci360-sellbird-feed-WORKSPACE_UUID`, and restart the API with the new configuration. Confirm missing header requests fail. Test with `{"id":"check-001","type":"test.ping","data":{"message":"Ready"}}` in staging. Use the same ID for each retry. A manual workflow run creates a ping. Dashboard tests can create sample leads, so use a test workspace.
6. Verify the response and the saved event in the intended workspace. The CRM rejects unsupported types. Send a stable ID (1–160 letters, digits, periods, hyphens, underscores or colons), type and event data. For leads include `data.person.email`. On timeout, check the feed before retrying.

## First-party intake

Workspace owners create a form binding under **Enquiries** (or via `POST /api/v1/intake-bindings`) with a `formId`, display label, and optional default representative. The API returns a one-time high-entropy bearer secret and stores only its SHA-256 digest in `intake_bindings`. Keep secrets strictly on your first-party server adapter — never embed them in browser bundles.

Submit normalized enquiries to `POST /intake/forms` with `Authorization: Bearer <token>`. The API resolves the workspace exclusively from the authenticated binding and rejects conflicting caller-supplied workspace IDs (`403`) or unknown forms (`404`). Within a single MySQL transaction, the server reserves `(w, connector, eventId)`, checks workspace suppressions, persists the enquiry and channel/purpose consent ledger (`consent_history`), links an existing workspace contact only on exact normalized email match, computes a business-hours response deadline (`routing_rules`), assigns an under-capacity representative (or routes to the visible fallback queue), and queues outbox actions in `intake_outbox`. Replays of the same payload return `200` with the original `enquiryId` and preserve withdrawal/suppression state; conflicting payloads for an existing `eventId` are stored in `intake_quarantine` (`409`) without mutating the original record or logging personal fields in audit tables. Overdue enquiries are escalated once per deadline by the worker (or `POST /api/v1/enquiries/escalate`).

## Ad platform & tagged website adapters

Workspace owners can configure independent connectors for **Google Ads lead forms** (`google_ads` → `POST /intake/google-ads`), **Facebook/Instagram Lead Ads** (`meta_lead_ads` → `POST /intake/meta-leads`), and **tagged website enquiries** (`tagged_website` → `POST /intake/website-tagged`) via `POST /api/v1/connectors`, and map external form IDs to services and purposes via `POST /api/v1/connectors/forms`. Each connector stores only its SHA-256 secret digest, tracks independent health status and reconciliation cursors (`connector_accounts`), and routes all normalized leads through the shared transactional idempotency, quarantine, suppression, capacity-routing, and SLA engine. Cursor-based reconciliation recovers missing events once and advances `lastCursor` only after durable commits; a revoked token (`401`/`403`) pauses **only** its own connector (`paused_auth`) without affecting other connectors.

## Service delivery

Agency teams preserve the `Suspect → Prospect → Approach → Negotiation → Closure → Order` pipeline and manage versioned quotes via `POST /api/v1/quotes` across `design`, `web`, `advertising`, `seo`, `social`, `video`, `print`, and `retention`. Discounts above 10% created by editors require owner sign-off (`POST /api/v1/quotes/:id/approve-discount`) before signing. Accepting an approved quote (`POST /api/v1/quotes/:id/accept`) records acceptance evidence and performs an idempotent transactional handoff creating one project (with a service-line scoped brief), one kickoff checklist, and one draft invoice. Duplicate or concurrent signed events return the original IDs. Publication, ad spend (`POST /api/v1/projects/:id/approve-controls`), and billing (`POST /api/v1/invoices/:id/approve-billing`) stay off until explicitly approved by a workspace owner.

## Attribution & client reporting

Workspace attribution reports (`GET /api/v1/reports/attribution`) reconcile distinct source events, unique enquiries, rep assignments, accepted leads, SLA response targets, non-cancelled meetings, signed deals, draft invoices, and idempotent payment receipts (`POST /api/v1/invoices/:id/receipts`, deduplicated by `receiptKey`). Replaying intake or receipt events leaves totals unchanged. Missing UTM tags, missing SLA deadlines, and unpaid signed deals are surfaced transparently under `missingData`. Financial totals are redacted for `member` roles, exports (`GET /api/v1/reports/export`) are owner-only, and frozen reporting periods (`POST /api/v1/reports/snapshots`) require explicit owner approval (`POST /api/v1/reports/snapshots/:id/approve`) before sharing.

## Additional eligible channels (M8)

Query `GET /api/v1/channels/catalog` for the current availability, required client permissions, revocation rules, and manual fallback of each channel:

- **LinkedIn Lead Sync (`linkedin_lead_sync` → `POST /intake/linkedin-leads`)**: **fixture verified** (live requires LinkedIn Marketing Developer Platform `r_marketing_leadgen_automation` approval). Revoked tokens pause only `linkedin_lead_sync` (`paused_auth` → `503`).
- **QR Event Capture (`qr_event` → `POST /intake/qr-event`)**: **fixture verified**. Maps event/booth QR codes via `connector_form_maps` with attendee opt-in evidence and independent token revocation.
- **Approved Batch Import (`approved_import` → `POST /api/v1/enquiries/import`)**: **fixture verified**. Serves as the manual fallback for paused or unavailable channels; requires a documented `permissionBasis`, enforces workspace suppressions, and is idempotent on `eventId`.
- **Unavailable integrations** (explicitly marked `unavailable` in the catalog until client API contracts/approvals exist): Organic Social Inboxes, YouTube Referrals (use `tagged_website`), Opt-in Website Chat, Permitted Regional Ad Platforms, and Licensed Business Portals. Scraping or bypassing access controls is never permitted.

## Outreach

Owners verify business contacts, generate drafts, edit and approve channels independently. Every draft creation and edit records a snapshot in `draft_versions` and invalidates prior approvals until re-approved (`GET /api/v1/campaigns/:id/versions`). Without a provider, approved steps become manual tasks. Copy a message, open the verified profile or Outlook and explicitly confirm only after sending. Full automatic delivery requires DELIVERY_ENABLED=true, DELIVERY_URL (trusted HTTPS relay), DELIVERY_KEY (bearer credential) and VERIFIED_SENDER (exact verified mailbox). Enter that address as the email sender in the draft dialog. LinkedIn also requires approved messaging API access and LINKEDIN_APPROVED=true; eligible WhatsApp Business messaging (`POST /api/v1/campaigns/whatsapp`) requires approved WhatsApp Business API access and `WHATSAPP_APPROVED=true`. Never supply browser cookies. Calendar bookings and reschedules are tracked idempotently by `bookingId` via `POST /api/v1/appointments`, `PATCH /api/v1/appointments/:id/reschedule`, and `POST /api/v1/appointments/:id/cancel`.

The relay must deduplicate the Idempotency-Key header, enforce sender, tenant and recipient authorization, and protect message content. It receives attemptId, campaignId, contactId, recipient, channel, sender, subject and body. Return a JSON state of sent with a receipt only for confirmed delivery, failed for a definitive rejection, or uncertain if pending. Ambiguous attempts never automatically retry. A due campaign whose contact opted out, changed or was archived after approval is stopped, and the next one is sent instead. Use POST /outreach/event with eventKey, contactId, attemptId, kind (delivered or failed) and provider receipt to reconcile. Reply, bounce and opt-out events use replied, bounced or opted out plus contactId and eventKey. Record suppression before importing previously opted-out contacts. Automated checks use 09:00–18:00 workspace time, 20 attempts per rolling hour and one step per tick. The follow-up waits three days from confirmation and the close waits four more.

No live provider, user mailbox, scheduler activation or hosting deployment is included. A production rollout also needs TLS, isolated credentials, a configured sender gateway, tested restoration, and operational monitoring.

## Sales playbook skills & Sellbird webhook data feed

Each workspace gets 7 editable Markdown sales playbooks (`sales_skills`) covering email frameworks, buying signals, objection handling, lead qualification, offer strategy, sales methodology, and manual LinkedIn guidelines. Owners and editors can manage them directly on the Dashboard or via:

- `GET /api/v1/sellbird/dashboard` — returns active playbooks, recent feed events, summary metrics, and the workspace webhook path.
- `POST /api/v1/sellbird/skills` (owner) / `PUT /api/v1/sellbird/skills/:id` (owner/editor) — create or edit playbooks with optimistic version locking.
- `POST /api/v1/sellbird/feed/simulate` (owner/editor) — inject a signed local fixture event (`lead.created`, `reply.received`, `meeting.booked`, `stage.changed`, `test.ping`) to verify the Dashboard feed without external credentials.
- `POST /intake/sellbird/:workspaceId` — receives external Sellbird webhook events signed with `Sellbird-Signature: t=<unix>,v1=<hmac_sha256>` (verified in constant time against `SELLBIRD_WEBHOOK_SECRET` with a 5-minute replay window) and deduplicated by `Sellbird-Delivery`. Inbound `lead.created` events also enter the CRM first-party enquiry pipeline with `marketingOptIn: false` by default.
- `n8n/sellbird-feed.json` — inactive workflow template (manual trigger + `POST /webhook/ci360-sellbird-feed`) that normalizes approved public company/lead payloads, signs them with HMAC-SHA256 via n8n's native Crypto node, and posts them to `POST /intake/sellbird/<workspaceId>` with zero execution payload logging.
