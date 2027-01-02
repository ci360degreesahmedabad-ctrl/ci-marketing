# CI360Degrees Marketing Automation — Development Log

> Commercial ambition (₹1,00,00,000 transferable software and IP value) is tracked separately from campaign income, agency turnover, development cost and formal valuation. Completing a milestone proves only the verified technical scope recorded below.

## Roadmap Status

| ID | Milestone | Local Status | CI Status |
|---|---|---|---|
| M0 | Baseline, branding and compatibility | locally verified (2026-12-31) | not run (local only) |
| M1 | Workspace isolation and first-party intake | locally verified (2026-12-31) | not run (local only) |
| M2 | Permission checks and sales routing | locally verified (2026-12-31) | not run (local only) |
| M3 | Google and Meta lead adapters | locally verified (2026-12-31) | not run (local only) |
| M4 | Company research and qualification | locally verified (2026-12-31) | not run (local only) |
| M5 | Outreach, booking and replies | locally verified (2026-12-31) | not run (local only) |
| M6 | Agency service delivery | locally verified (2026-12-31) | not run (local only) |
| M7 | Attribution and client reporting | locally verified (2027-01-01) | not run (local only) |
| M8 | Additional eligible channels | locally verified (2027-01-01) | not run (local only) |
| M9 | Operations and transferable release | locally verified (2027-01-01) | not run (local only) |

---

## M0 — Baseline, branding and compatibility (2026-12-31)

### Scope and acceptance scenarios

- Verify default full brand (`CI360Degrees Marketing Automation`) across API config, HTML title, login view, sidebar wordmark, OpenAPI metadata, Compose defaults, `.env.example`, and n8n workflow templates.
- Verify custom `PRODUCT_NAME` override via `/api/v1/auth/config` and UI rendering.
- Verify sign-in, roles (`owner`, `editor`, `member`, super admin), invitation/reset flows without email relay, demo mode restrictions, and existing CRM stages (`Suspect`, `Prospect`, `Approach`, `Negotiation`, `Closure`, `Order`).
- Verify worker job recovery (`work(w)`), machine endpoints (`/automation/tick`, `/outreach/tick`, `/outreach/event`), and three inactive n8n templates (`n8n/search.json`, `n8n/delivery.json`, `n8n/events.json`).
- Preserve compatibility: `X-Astra` header, session cookies (`__Host-astra` in production / `astra` in dev), package name (`astra`), existing workspace data, machine endpoint paths, and MySQL migrations.
- Document gaps between the current baseline and upcoming roadmap milestones.

### Starting revision and changed files

- **Remote (`origin/main`)**: `0b2ac1a` (`Merge pull request #1 from ci360degreesahmedabad-ctrl/claude/amazing-mendel-wceiin`).
- **Local checkout**: `main` at `0b2ac1a` with uncommitted local M0 changes (not yet committed or pushed).
- **Changed files (already present in working tree and preserved)**:
  - `.env.example`, `compose.yaml`, `README.md`, `docs/openapi.json`
  - `packages/shared/index.ts` (`defaultProductName = "CI360Degrees Marketing Automation"`)
  - `apps/api/auth.ts` (`productName()` helper), `apps/api/server.ts`
  - `apps/web/core.tsx` (branded `Logo` wordmark), `apps/web/index.html`, `apps/web/style.css`
  - `database/seed.ts` (demo workspace name `CI360Degrees Studio` for new seeds)
  - `n8n/search.json`, `n8n/delivery.json`, `n8n/events.json` (branded names; inactive templates)
  - `tests/views.spec.ts` and refreshed screenshots under `docs/screens/*.png`
- **Changed/added files in this run**:
  - `tests/domain.test.ts` — added contract test verifying `defaultProductName`, exact 6 CRM stages, `package.json` `name === "astra"`, and all three n8n templates (`active: false`, `saveData*Execution: "none"`, `httpHeaderAuth`, exact POST URLs and credential IDs).
  - `tests/production.test.ts` — added assertions verifying default `brand` (`CI360Degrees Marketing Automation`) and custom `PRODUCT_NAME` override (`Custom Agency Desk`) on `/api/v1/auth/config`, with `PRODUCT_NAME` cleared by default in the test harness.
  - `docs/DEVELOPMENT-LOG.md` — created this development log.
- **Untracked local reference files preserved**: `docs/CODEX-DEVELOPMENT-LOOP.md`, `output/`.

### Behavior delivered and how to reproduce it with fictional data

1. Point `DATABASE_URL` and `TEST_DATABASE_URL` to a fresh disposable MySQL database ending in `_test` (for example `127.0.0.1:33719/astra_test`) with `DEMO=true` and production credentials cleared.
2. Run `npm run migrate`, `npm run build`, `npm test`, and `npm run e2e`.
3. Observe:
   - Default brand renders as `CI360Degrees Marketing Automation` in `/api/v1/auth/config`, `<title>`, login screen, and sidebar across 1440, 768, and 390 px viewports.
   - Setting `PRODUCT_NAME="Custom Agency Desk"` overrides `/api/v1/auth/config` (`body.brand`) without altering `X-Astra`, `__Host-astra` cookies, or machine routes.
   - All 6 CRM stages, role enforcement, workspace isolation, worker lease recovery, demo-mode safeguards, and super-admin bootstrap pass against MySQL.
   - All 3 n8n templates parse cleanly, remain `active: false`, disable execution data retention, and target `/automation/tick`, `/outreach/tick`, and `/outreach/event`.

### Commands and results

All test and migration runs executed against a freshly recreated disposable database (`127.0.0.1:33719/astra_test`) with `DEMO=true` and production/relay/super-admin env vars cleared.

| Command | Result | Details |
|---|---|---|
| `npm.cmd run lint` | Passed | 0 errors, 0 warnings (`eslint apps packages database tests`) |
| `npm.cmd run typecheck` | Passed | 0 errors (`tsc --noEmit`) |
| `npm.cmd run migrate` | Passed | Applied `202612310001_init` and `202612310002_access_and_retries` cleanly on empty `astra_test` |
| `npm.cmd run build` | Passed | Vite built `dist/` (10 nonempty files, 0 symlinks, 0 `.env*`/`*.pem`/`*.key`) |
| `npm.cmd test` | Passed | **10 passed, 0 failed, 0 skipped** (8 domain/contract tests + `tests/mysql.test.ts` + `tests/production.test.ts`, both executed against `astra_test`) |
| `npm.cmd run e2e` | Passed | **3 passed, 0 failed** (`workspace at 1440`, `workspace at 768`, `workspace at 390`) |
| `git diff --check` | Passed | No whitespace or conflict-marker issues |

> Note: `npm ci` was skipped in this local iteration to preserve the verified local `node_modules` install; `package-lock.json` is unchanged.

### Database changes, rollout controls and recovery procedure

- **Database changes**: None in M0. Existing migrations (`202612310001_init`, `202612310002_access_and_retries`) remain untouched and verified on an empty database.
- **Rollout controls**: Live AI (`ALLOW_PAID=false`), live delivery (`DELIVERY_ENABLED=false`), LinkedIn messaging (`LINKEDIN_APPROVED=false`), and all three n8n workflow templates (`active: false`) remain off by default.
- **Recovery procedure**: Since no schema or destructive data changes were made, rolling back M0 requires only reverting the application files and rebuilding `dist/`.

### Connector status, baseline gaps and remaining access requirements

- **n8n templates (fixture/contract verified; inactive in repo)**:
  - `n8n/search.json` → `POST http://api:4180/automation/tick` (`CONFIGURE_search`)
  - `n8n/delivery.json` → `POST http://api:4180/outreach/tick` (`CONFIGURE_delivery`)
  - `n8n/events.json` → `POST http://api:4180/outreach/event` (`CONFIGURE_events` + `PROVIDER_SECRET` webhook header)
  - Note: In the repo templates, `n8n/events.json` does not set a fixed `webhookId` on the webhook node; n8n v2 may prefix the live webhook path with `<workflowId>/start/astra-events` until a `webhookId` is pinned or configured in n8n.
- **Remaining 8 proposed workflows**: Not yet built (tracked in M1–M9: inbound forms, reconciliation, owner deadlines, calendar updates, quote acceptance, conversion feedback, reporting, privacy).
- **Documented baseline gaps (for M1–M9)**:
  1. No first-party authenticated form intake endpoint, durable event/outbox table, or quarantine queue yet (M1).
  2. No channel/purpose consent history, rep capacity/business-hours routing, or overdue response SLA escalation yet (M2).
  3. No Google Ads or Meta Lead Ads adapters/reconciliation cursors yet (M3).
  4. Research extraction lacks field-level confidence, competing identity resolution, and manual-override preservation (M4).
  5. No WhatsApp Business messaging or calendar booking/reschedule flows yet (M5).
  6. No quote versioning, discount authority, acceptance evidence, or idempotent order-to-project/invoice handoff yet (M6).
  7. No attribution reconciliation or client-scoped reporting exports yet (M7).
  8. No external live provider credentials, hosting TLS, or pilot sign-offs configured (M8–M9).

### Remote revision, run URL and result

- **Local only** (not pushed). `origin/main` remains at `0b2ac1a`. GitHub Actions CI has not been run on the local M0 diff.

### Unresolved risks and exact next action

- **Unresolved risks**:
  - Local working tree has uncommitted M0 changes (including refreshed `docs/screens/*.png`); review and commit on a feature branch before requesting CI verification.
  - `.git` directory ownership on this Windows host requires `-c safe.directory="C:/Users/prade/Desktop/ci-marketing agency"` unless added to global Git config or ownership is corrected.
  - `apps/api/worker.ts` writes its heartbeat to `/tmp/astra-worker` (POSIX path; silently ignored on Windows if `/tmp` does not exist).
- **Exact next action**: Begin **M1 — Workspace isolation and first-party intake** by defining the OpenAPI contract for authenticated first-party form intake (`eventId`, `formId`, `occurredAt`, `contact`, `service`, `purpose`, `marketingOptIn`), adding failing regression tests for duplicate concurrency, payload quarantine, cross-tenant rejection, and consent preservation, then implementing the additive Prisma SQL migration, Express route, worker/outbox behavior, and UI view.

---

## M1 — Workspace isolation and first-party intake (2026-12-31)

### Scope and acceptance scenarios

- Bind a first-party website form (`formId`) to a client workspace (`w`) using a dedicated hashed bearer secret stored in `intake_bindings` (never exposed to browser bundles or list/export responses).
- Accept normalized first-party enquiries at `POST /intake/forms`, resolving tenant exclusively from the authenticated binding and rejecting conflicting caller-supplied workspace IDs (`403`), invalid auth (`401`), and unknown forms (`404`).
- In a single MySQL transaction, reserve `(w, connector, eventId)` in `intake_events`, persist the normalized enquiry and consent evidence (`purpose`, `marketingOptIn`, `permissionStatus`, `consentEvidence`), link an existing workspace contact only on exact normalized email match, assign a representative (or route to `fallback_queue` when none exists), record visible timeline events in `enquiry_history`, and queue a non-promotional acknowledgement in `intake_outbox`.
- Handle concurrent duplicate submissions idempotently (`200` with original `enquiryId`), quarantine conflicting payloads for an existing `eventId` (`409` into `intake_quarantine` without mutating the original enquiry or leaking PII into audit/quarantine), preserve separate enquiries for two genuine requests from one person, allow two clients to use the same provider `eventId`, isolate reads/exports across workspaces, recover outbox work when the worker starts, support withdrawal before dispatch (`POST /api/v1/enquiries/:id/withdraw`) with zero promotional sends, and leave zero partial state on DB failure so retries succeed.
- Surface source, owner/fallback queue, age, permission, next action, history, quarantine alerts, and form bindings in the React UI across 1440, 768, and 390 px viewports.

### Starting revision and changed files

- **Remote (`origin/main`)**: `0b2ac1a` (unchanged; local only).
- **Changed/added files for M1**:
  - `database/migrations/202612310003_first_party_intake/migration.sql` — additive migration adding `intake_bindings`, `intake_events`, `enquiries`, `intake_outbox`, `intake_quarantine`, and `enquiry_history` with composite `(w, id)` primary keys and workspace foreign keys.
  - `packages/shared/index.ts` — added `enquiryPurposes`, `formIdSchema`, `intakeBinding`, and `firstPartyEnquiry` Zod schemas.
  - `apps/api/intake.ts` — implemented `ingestFirstPartyEnquiry`, `processIntakeOutbox`, `intakeMachine` (`POST /intake/forms`), and `intakeCrm` (`GET /enquiries`, `GET /enquiries/export`, `GET /enquiries/:id`, `POST /enquiries/:id/withdraw`, `GET/POST /intake-bindings`, `POST /intake-bindings/:id/revoke`).
  - `apps/api/app.ts` — mounted `intakeMachine`.
  - `apps/api/crm.ts` — mounted `intakeCrm` and added M1 tables (with `secretHash` redacted) to `/api/v1/privacy`.
  - `apps/api/worker.ts` — added `processIntakeOutbox(id)` to the per-workspace worker loop.
  - `apps/web/enquiries.tsx` — added the Enquiries screen (metrics, enquiries table with source/owner/age/permission/next action/history/withdraw confirmation, quarantine list, and owner form-binding management with one-time token display).
  - `apps/web/main.tsx` — added `/enquiries` navigation route and on-demand query invalidation.
  - `docs/openapi.json` & `docs/integrations.md` — documented the M1 intake and enquiry API contract and integration setup.
  - `tests/intake.test.ts` — added end-to-end MySQL regression tests covering all 12 M1 scenarios.
  - `tests/views.spec.ts` & `docs/screens/enquiries-{1440,768,390}.png` — added responsive UI verification for `/enquiries`.

### Behavior delivered and how to reproduce it with fictional data

1. Point `DATABASE_URL` and `TEST_DATABASE_URL` to a fresh disposable MySQL database ending in `_test` (`127.0.0.1:33719/astra_test`) with `DEMO=true` and production credentials cleared.
2. Run `npm run migrate`, `npm run build`, `npm run e2e`, and `npm test`.
3. In the UI (or via API), an owner creates a form binding for `agency-quote`, receives a one-time bearer token, and submits the sample enquiry (`eventId`, `formId: "agency-quote"`, `contact.email`, `service: "website"`, `purpose: "respond_to_quote"`, `marketingOptIn: false`) to `POST /intake/forms`. Concurrent duplicates return one `enquiryId`, conflicting payloads are quarantined (`409`), and withdrawal cancels queued outbox actions with zero promotional sends.

### Commands and results

Executed in exact CI order against a freshly recreated empty `127.0.0.1:33719/astra_test` database with `DEMO=true` and production/relay/super-admin env vars cleared:

| Command | Result | Details |
|---|---|---|
| `npm.cmd run lint` | Passed | 0 errors, 0 warnings |
| `npm.cmd run typecheck` | Passed | 0 errors |
| `npm.cmd run migrate` | Passed | Applied `202612310001_init`, `202612310002_access_and_retries`, and `202612310003_first_party_intake` on empty DB (also verified upgrade path over existing `0001`+`0002`) |
| `npm.cmd run build` | Passed | Vite built `dist/` (10 nonempty files, 0 symlinks, 0 `.env*`/`*.pem`/`*.key`) |
| `npm.cmd run e2e` | Passed | **3 passed, 0 failed** (`workspace at 1440`, `768`, `390`, including `/enquiries` with 0 page errors and 0 horizontal overflow) |
| `npm.cmd test` | Passed | **11 passed, 0 failed, 0 skipped** (`domain.test.ts`, `intake.test.ts`, `mysql.test.ts`, `production.test.ts`) |
| `git diff --check` | Passed | 0 whitespace/conflict issues |

### Database changes, rollout controls and recovery procedure

- **Database changes**: Additive migration `202612310003_first_party_intake` creating 6 new workspace-scoped tables (`intake_bindings`, `intake_events`, `enquiries`, `intake_outbox`, `intake_quarantine`, `enquiry_history`). Zero modifications to existing tables.
- **Rollout controls**: Form intake is inactive until a workspace owner explicitly creates a binding (`intake_bindings`). Live external delivery, paid AI, and n8n schedules remain off.
- **Recovery procedure**: To disable intake immediately without data loss, revoke active bindings via `POST /api/v1/intake-bindings/:id/revoke` (or set `active = 0`). Because all tables are additive, rolling back application code leaves existing CRM data unaffected; dropping the 6 new tables restores the pre-M1 schema if needed on a non-production environment.

### Connector status and remaining access requirements

- **First-party form intake (`POST /intake/forms`)**: **fixture verified** locally against MySQL. No external provider credentials required.
- **Google Ads / Meta Lead Ads / WhatsApp / Calendar**: Not yet implemented (M3, M5). All live integrations remain off.

### Remote revision, run URL and result

- **Local only** (not pushed). `origin/main` remains at `0b2ac1a`.

### Unresolved risks and exact next action

- **Unresolved risks**:
  - Local working tree holds uncommitted M0 + M1 changes; review and commit on a feature branch before requesting GitHub Actions CI verification.
  - `intake_outbox` currently processes non-promotional acknowledgement state transitions; M2 will add business-hours/time-zone SLA deadlines, rep capacity routing, and overdue escalation.
- **Exact next action**: Begin **M2 — Permission checks and sales routing** (channel/purpose history, suppression enforcement, workspace business-hours & time-zone assignment rules, rep capacity, fallback queue, overdue escalation, and withdrawal cancelling queued promotions across replays).

---

## M2 — Permission checks and sales routing (2026-12-31)

### Scope and acceptance scenarios

- Build durable channel and purpose consent history (`consent_history`) without storing raw personal fields in evidence/audit logs.
- Enforce shared workspace suppressions (`suppressions.identityHash`) across intake, outbox processing, and CRM campaigns so suppressed or previously withdrawn contacts are declined (`status: "declined"`, `permissionStatus: "suppressed"`, `queueStatus: "declined"`, zero outbox items queued).
- Implement workspace routing rules (`routing_rules`: IANA `zone`, business hours `workStart`–`workEnd`, working days `workDays`, business-minutes `slaMinutes`, `repCapacity`, and `fallbackQueueName`).
- Compute business-hours response deadlines (`computeBusinessDeadline`) respecting time zones and weekends, enforce rep capacity limits (routing overflow to the visible fallback queue as an unowned lead), and escalate overdue enquiries **once per deadline** (`enquiry_escalations` with `UNIQUE(w, enquiryId, deadlineAt)`).
- Guarantee withdrawal cancels queued promotions (`intake_outbox.promotional = 1`) and **survives replay** of the original intake event.

### Starting revision and changed files

- **Remote (`origin/main`)**: `0b2ac1a` (unchanged; local only).
- **Changed/added files for M2**:
  - `database/migrations/202612310004_permissions_and_routing/migration.sql` — additive migration adding `consent_history`, `routing_rules`, `enquiry_escalations`, and nullable SLA/decline columns (`responseDueAt`, `escalatedAt`, `declinedReason`) + index on `enquiries`.
  - `packages/shared/index.ts` — added `routingRuleSchema` and pure `computeBusinessDeadline(...)` helper.
  - `apps/api/intake.ts` — added suppression/decline intake enforcement, channel/purpose `consent_history` logging, capacity-aware rep assignment + fallback queue, business-hours `responseDueAt`, `escalateOverdueEnquiries(w, now)`, withdrawal suppression + cross-enquiry promotion cancellation + replay survival, and routes `GET/POST /api/v1/routing-rules`, `POST /api/v1/enquiries/escalate`, and `POST /api/v1/suppressions`.
  - `apps/api/worker.ts` — added `escalateOverdueEnquiries(id)` to the per-workspace worker cycle.
  - `apps/api/crm.ts` — added `consent_history`, `routing_rules`, and `enquiry_escalations` to `/api/v1/privacy`.
  - `apps/web/enquiries.tsx` & `apps/web/main.tsx` — added Routing & SLA rules form, Check overdue SLAs button, declined/fallback/escalation metrics, SLA deadline & escalation status, and consent ledger display.
  - `docs/openapi.json` & `docs/integrations.md` — documented the M2 routing, escalation, and suppression endpoints and behavior.
  - `tests/domain.test.ts` — added unit test for `computeBusinessDeadline` across `Asia/Kolkata` and `UTC` with weekend rollover.
  - `tests/routing.test.ts` — added end-to-end MySQL regression test proving assigned SLA deadline, capacity overflow to unowned fallback lead, single overdue escalation per deadline, marketing opt-in withdrawal cancelling queued promotions and surviving replay, declined suppressed request, and non-PII `consent_history`.
  - `tests/intake.test.ts` & `tests/views.spec.ts` — aligned M1 outbox check with strict shared-subject suppression and verified `Routing & SLA rules` at 1440, 768, and 390 px.

### Behavior delivered and how to reproduce it with fictional data

1. Point `DATABASE_URL` and `TEST_DATABASE_URL` to a fresh disposable MySQL database ending in `_test` (`127.0.0.1:33719/astra_test`) with `DEMO=true` and production credentials cleared.
2. Run `npm run migrate`, `npm run build`, `npm run e2e`, and `npm test`.
3. In `tests/routing.test.ts`: a workspace configured with `Asia/Kolkata`, `09:00`–`18:00` Mon–Fri, 60-minute SLA, and `repCapacity: 1` assigns enquiry #1 to the available rep (with Monday `04:00Z` deadline for a Friday 17:30 IST submission), routes enquiry #2 to the unowned fallback queue, escalates enquiry #1 exactly once after its deadline passes, cancels enquiry #3's queued promotional outbox item upon withdrawal and preserves `withdrawn` status across replay, and declines enquiry #4 for the suppressed email with zero outbox items.

### Commands and results

Executed in exact CI order against a freshly recreated empty `127.0.0.1:33719/astra_test` database with `DEMO=true` and production/relay/super-admin env vars cleared:

| Command | Result | Details |
|---|---|---|
| `npm.cmd run lint` | Passed | 0 errors, 0 warnings |
| `npm.cmd run typecheck` | Passed | 0 errors |
| `npm.cmd run migrate` | Passed | Applied `0001` through `0004` cleanly on empty DB (upgrade path from `0001`–`0003` also verified) |
| `npm.cmd run build` | Passed | Vite built `dist/` (10 nonempty files, 0 symlinks, 0 `.env*`/`*.pem`/`*.key`) |
| `npm.cmd run e2e` | Passed | **3 passed, 0 failed** (`workspace at 1440`, `768`, `390`, including `/enquiries` with Routing & SLA rules) |
| `npm.cmd test` | Passed | **13 passed, 0 failed, 0 skipped** (`domain.test.ts`, `intake.test.ts`, `mysql.test.ts`, `production.test.ts`, `routing.test.ts`) |
| `git diff --check` | Passed | 0 whitespace/conflict issues |

### Database changes, rollout controls and recovery procedure

- **Database changes**: Additive migration `202612310004_permissions_and_routing` (3 new tables + 3 nullable columns and 1 index on `enquiries`). Existing rows require no backfill (`NULL` deadlines are safely ignored by escalation).
- **Rollout controls**: Workspaces without custom `routing_rules` default to their workspace time zone, `09:00`–`18:00` Mon–Fri, 60-minute SLA, and capacity 5. Live external sends, paid AI, and n8n schedules remain off.
- **Recovery procedure**: Application rollback is safe against the additive schema (all new columns are nullable and unused by earlier code).

### Connector status and remaining access requirements

- **First-party intake + permission/routing engine**: **fixture verified** locally against MySQL.
- **Google Ads & Meta Lead Ads adapters**: Not yet implemented (next milestone M3).

### Remote revision, run URL and result

- **Local only** (not pushed). `origin/main` remains at `0b2ac1a`.

### Unresolved risks and exact next action

- **Unresolved risks**:
  - Local working tree holds uncommitted M0 + M1 + M2 changes; review and commit on a feature branch before requesting GitHub Actions CI verification.
- **Exact next action**: Begin **M3 — Google and Meta lead adapters** (independent Google Ads lead form and Facebook/Instagram Lead Ads adapters with authenticated intake, form mapping, test fixtures, replay, quarantine, cursor-based reconciliation, connector health status, tagged website enquiry mapping, missing-event recovery once, and revoked-token isolation pausing only its connector).

---

## M3 — Google and Meta lead adapters (2026-12-31)

### Scope and acceptance scenarios

- Build independent **Google Ads lead form** (`POST /intake/google-ads`) and **Facebook/Instagram Lead Ads** (`POST /intake/meta-leads`) adapters with authenticated intake, external form mapping (`connector_form_maps`), test fixtures, idempotent replay, conflicting-payload quarantine, cursor-based reconciliation (`reconcileConnector`), and independent connector health status (`connector_accounts`).
- Map **tagged website enquiries** (`POST /intake/website-tagged`) separately (`connector: "tagged_website"`) with validated UTM and `sourceTag` attribution fields on `enquiries`.
- Demonstrate that cursor-based reconciliation recovers a missing provider event **once** and advances `lastCursor` only after durable commits.
- Demonstrate that a revoked provider token (`401`/`403` / `TOKEN_REVOKED`) pauses **only** its connector (`paused_auth`, returning `503` on new webhooks until reconnected) while other connectors remain `active` and continue ingesting leads.

### Starting revision and changed files

- **Remote (`origin/main`)**: `0b2ac1a` (unchanged; local only).
- **Changed/added files for M3**:
  - `database/migrations/202612310005_ad_lead_adapters/migration.sql` — additive migration creating `connector_accounts` and `connector_form_maps`, plus nullable attribution columns (`sourceTag`, `utmSource`, `utmMedium`, `utmCampaign`) on `enquiries`.
  - `packages/shared/index.ts` — added `adapterConnectors`, `connectorCreateSchema`, `connectorFormMapSchema`, `googleAdsLeadSchema`, `metaLeadSchema`, and `taggedWebsiteEnquirySchema`.
  - `apps/api/adapters.ts` — implemented Google Ads, Meta Lead Ads, and tagged website normalizers, authenticated intake routes (`/intake/google-ads`, `/intake/meta-leads`, `/intake/website-tagged`), cursor-based `reconcileConnector` with revoked-token isolation, and workspace CRM endpoints (`GET/POST /api/v1/connectors`, `POST /api/v1/connectors/:id/pause`, `POST /api/v1/connectors/forms`).
  - `apps/api/intake.ts` — extended `ingestFirstPartyEnquiry` with optional `attribution` persistence and included connector health & form maps in `GET /api/v1/enquiries`.
  - `apps/api/app.ts` & `apps/api/crm.ts` — mounted `adaptersMachine` and `adaptersCrm`, and included `connector_accounts` (without `secretHash`) and `connector_form_maps` in `/api/v1/privacy`.
  - `apps/web/enquiries.tsx` & `apps/web/main.tsx` — added **Lead connectors & health** panel with status pills, cursors, pause action, and form mapping summary.
  - `docs/openapi.json` & `docs/integrations.md` — documented all M3 adapter, connector, and form-mapping endpoints and reconciliation/revocation behavior.
  - `tests/adapters.test.ts` — added full MySQL regression test covering Google Ads, Meta (Instagram) Lead Ads, tagged website enquiries, replay, quarantine, unmapped forms, missing-event recovery once, cursor advancement, and revoked-token isolation.
  - `tests/views.spec.ts` — verified `Lead connectors & health` across 1440, 768, and 390 px viewports.

### Behavior delivered and how to reproduce it with fictional data

1. Point `DATABASE_URL` and `TEST_DATABASE_URL` to a fresh disposable MySQL database ending in `_test` (`127.0.0.1:33719/astra_test`) with `DEMO=true` and production credentials cleared.
2. Run `npm run migrate`, `npm run build`, `npm run e2e`, and `npm test`.
3. `tests/adapters.test.ts` creates independent `google_ads`, `meta_lead_ads`, and `tagged_website` connectors, maps provider form IDs, ingests fixture leads, verifies replay (`200`) and conflict quarantine (`409`), runs cursor-based reconciliation to recover one missing Google Ads lead exactly once, triggers a `TOKEN_REVOKED` failure on `meta_lead_ads` (`paused_auth` → `503`), and confirms `google_ads` remains `active` and accepts new leads (`201`).

### Commands and results

Executed in exact CI order against a freshly recreated empty `127.0.0.1:33719/astra_test` database with `DEMO=true` and production/relay/super-admin env vars cleared:

| Command | Result | Details |
|---|---|---|
| `npm.cmd run lint` | Passed | 0 errors, 0 warnings |
| `npm.cmd run typecheck` | Passed | 0 errors |
| `npm.cmd run migrate` | Passed | Applied `0001` through `0005` cleanly on empty DB (upgrade path from `0001`–`0004` also verified) |
| `npm.cmd run build` | Passed | Vite built `dist/` (10 nonempty files, 0 symlinks, 0 `.env*`/`*.pem`/`*.key`) |
| `npm.cmd run e2e` | Passed | **3 passed, 0 failed** (`workspace at 1440`, `768`, `390`, including `Lead connectors & health` on `/enquiries`) |
| `npm.cmd test` | Passed | **14 passed, 0 failed, 0 skipped** (`domain.test.ts`, `intake.test.ts`, `mysql.test.ts`, `production.test.ts`, `routing.test.ts`, `adapters.test.ts`) |
| `git diff --check` | Passed | 0 whitespace/conflict issues |

### Database changes, rollout controls and recovery procedure

- **Database changes**: Additive migration `202612310005_ad_lead_adapters` (2 new tables + 4 nullable attribution columns on `enquiries`).
- **Rollout controls**: All connectors remain unconfigured/inactive until a workspace owner explicitly creates a connector and form mapping. Live ad-platform API calls, OAuth credentials, and schedules remain off.
- **Recovery procedure**: Any misbehaving connector can be paused individually via `POST /api/v1/connectors/:id/pause` without impacting other connectors or first-party intake. Schema changes are strictly additive.

### Connector status and remaining access requirements

- **Google Ads lead form adapter**: **fixture verified** (sandbox & live require client Google Ads webhook key / OAuth developer token).
- **Meta (Facebook/Instagram) Lead Ads adapter**: **fixture verified** (sandbox & live require client Meta App / Page `leads_retrieval` permission and webhook verification).
- **Tagged website enquiry adapter**: **fixture verified**.

### Remote revision, run URL and result

- **Local only** (not pushed). `origin/main` remains at `0b2ac1a`.

### Unresolved risks and exact next action

- **Unresolved risks**:
  - Local working tree holds uncommitted M0–M3 changes; review and commit on a feature branch before requesting GitHub Actions CI verification.
- **Exact next action**: Begin **M4 — Company research and qualification** (extend approved research jobs with source, timestamp, evidence, field confidence, competing identity matches and review; keep genuine inbound requests visible regardless of score; demonstrate lead deduplication without losing source or overwriting manual corrections; test missing evidence, malformed AI output, and quota exhaustion).

---

## M4 — Company research and qualification (2026-12-31)

### Scope and acceptance scenarios

- Extend approved research jobs (`apps/api/ai.ts`, `apps/api/leads.ts`) with primary `sourceUrl`, UTC `observedAt` timestamps on candidates and evidence, per-fact `confidence` (`0–100`), `identityConflict` / `competingCompanyId` / `reviewRequired` flags for competing identity matches, and mandatory human review (never auto-adding competing matches).
- Keep genuine inbound requests visible regardless of qualification score (`POST /api/v1/enquiries/:id/qualify` stores `qualificationScore` and `qualificationSummary` while keeping `status: "open"`).
- Demonstrate lead deduplication preserving every source URL and timestamp in `candidate_sources` (`GET /api/v1/leads/:id/sources`) without overwriting human-corrected facts (`PATCH /api/v1/facts/:id` sets `manualOverride = 1`).
- Verify failure handling for missing evidence, malformed AI output, and daily AI quota exhaustion (`429`).

### Starting revision and changed files

- **Remote (`origin/main`)**: `0b2ac1a` (unchanged; local only).
- **Changed/added files for M4**:
  - `database/migrations/202612310006_research_qualification/migration.sql` — additive migration adding `confidence` and `manualOverride` on `facts`, `observedAt` on `evidence`, `sourceUrl`/`observedAt`/`identityConflict`/`competingCompanyId`/`reviewRequired` on `candidates`, `qualificationScore`/`qualificationSummary` on `enquiries`, and the `candidate_sources` table.
  - `apps/api/ai.ts` — added `confidence` (`0–100`) to the fact Zod schema and sample fixture.
  - `apps/api/leads.ts` — extended `ingest(...)` and `promote(...)` to persist source timestamps, `candidate_sources`, competing identity flags, and manual-override-safe deduplication; added `PATCH /api/v1/facts/:id` and `GET /api/v1/leads/:id/sources`.
  - `apps/api/intake.ts` — added `POST /api/v1/enquiries/:id/qualify` keeping genuine inbound enquiries open and visible regardless of score.
  - `apps/api/crm.ts` — added `candidate_sources` to `/api/v1/privacy`.
  - `apps/web/leads.tsx` & `apps/web/enquiries.tsx` — surfaced competing identity warnings, source URL/timestamp, fact confidence % + manual override labels, and inbound qualification score badges.
  - `docs/openapi.json` & `docs/integrations.md` — documented the M4 research, manual override, and qualification endpoints.
  - `tests/research.test.ts` — added MySQL regression test covering all M4 acceptance and failure scenarios.

### Behavior delivered and how to reproduce it with fictional data

1. Point `DATABASE_URL` and `TEST_DATABASE_URL` to a fresh disposable MySQL database ending in `_test` (`127.0.0.1:33719/astra_test`) with `DEMO=true` and production credentials cleared.
2. Run `npm run migrate`, `npm run build`, `npm run e2e`, and `npm test`.
3. `tests/research.test.ts` ingests a researched company with source URL, timestamp, evidence, and confidence; promotes it; applies a manual correction to `sector` (`PATCH /api/v1/facts/:id`); ingests a duplicate domain from a second source and verifies both sources are retained in `candidate_sources` while the manual correction is untouched; ingests a competing identity (same name, different domain) and verifies it stays in `review` with `identityConflict=1`; scores a genuine inbound enquiry at `10/100` and confirms it remains `open` and visible; and verifies missing evidence, malformed JSON, and `429` quota exhaustion failures.

### Commands and results

Executed in exact CI order against a freshly recreated empty `127.0.0.1:33719/astra_test` database with `DEMO=true` and production/relay/super-admin env vars cleared:

| Command | Result | Details |
|---|---|---|
| `npm.cmd run lint` | Passed | 0 errors, 0 warnings |
| `npm.cmd run typecheck` | Passed | 0 errors |
| `npm.cmd run migrate` | Passed | Applied `0001` through `0006` cleanly on empty DB (upgrade path from `0001`–`0005` also verified) |
| `npm.cmd run build` | Passed | Vite built `dist/` (10 nonempty files, 0 symlinks, 0 `.env*`/`*.pem`/`*.key`) |
| `npm.cmd run e2e` | Passed | **3 passed, 0 failed** (`workspace at 1440`, `768`, `390`) |
| `npm.cmd test` | Passed | **15 passed, 0 failed, 0 skipped** (`domain.test.ts`, `intake.test.ts`, `mysql.test.ts`, `production.test.ts`, `routing.test.ts`, `adapters.test.ts`, `research.test.ts`) |
| `git diff --check` | Passed | 0 whitespace/conflict issues |

### Database changes, rollout controls and recovery procedure

- **Database changes**: Additive migration `202612310006_research_qualification` (1 new table + nullable/defaulted columns on `facts`, `evidence`, `candidates`, and `enquiries`).
- **Rollout controls**: Paid AI (`ALLOW_PAID=false`) and auto-add remain off by default. Existing records receive safe defaults (`confidence=80`, `manualOverride=0`).
- **Recovery procedure**: Schema changes are strictly additive; rolling back application code preserves all existing CRM and research records.

### Connector status and remaining access requirements

- **AI research & qualification**: **fixture verified** locally (`ALLOW_PAID=false`). Live extraction requires `CLAUDE_KEY`, `CLAUDE_MODEL`, `ALLOWED_HOSTS`, and `ALLOW_PAID=true`.

### Remote revision, run URL and result

- **Local only** (not pushed). `origin/main` remains at `0b2ac1a`.

### Unresolved risks and exact next action

- **Unresolved risks**:
  - Local working tree holds uncommitted M0–M4 changes; review and commit on a feature branch before requesting GitHub Actions CI verification.
- **Exact next action**: Begin **M5 — Outreach, booking and replies** (approved email, manual LinkedIn tasks, eligible WhatsApp business messaging, calendar appointments/rescheduling in separate steps, draft & approval versioning, quiet hours, concurrent queue claims, cancellation, bounce, reply, objection, uncertain delivery held for reconciliation, and repeat receipts).

---

## M5 — Outreach, booking and replies (2026-12-31)

### Scope and acceptance scenarios

- Support approved email, manual LinkedIn tasks, eligible **WhatsApp Business** messaging (`POST /api/v1/campaigns/whatsapp`, gated by `WHATSAPP_APPROVED=true` for live delivery), and **calendar bookings/rescheduling** (`appointments`) in separate steps.
- Version drafts and approvals (`draft_versions` + `approvals`, exposed via `GET /api/v1/campaigns/:id/versions`), invalidating prior approvals on edit and enforcing current approved version immediately before send.
- Test quiet hours (`09:00`–`18:00` workspace time), concurrent queue claims, cancellation (`POST /api/v1/campaigns/:id/stop`), bounce, reply, objection (`opted out`, including phone suppression), uncertain delivery held for reconciliation (no automatic retry until reconciled via `delivered`/`failed`), repeat receipts (idempotent deduplication), and idempotent/rescheduled/cancelled calendar appointments.

### Starting revision and changed files

- **Remote (`origin/main`)**: `0b2ac1a` (unchanged; local only).
- **Changed/added files for M5**:
  - `database/migrations/202612310007_outreach_whatsapp_calendar/migration.sql` — additive migration extending `campaigns.channel` ENUM with `'whatsapp'` and creating `draft_versions` and `appointments` (`UNIQUE(w, bookingId)`).
  - `packages/shared/index.ts` — added `appointmentSchema` and `rescheduleSchema`.
  - `apps/api/outreach.ts` — added eligible WhatsApp Business channel support (`WHATSAPP_APPROVED`), phone suppression in `identities(c)`, `draft_versions` snapshots on create/edit, `GET /api/v1/campaigns/:id/versions`, and calendar appointment CRUD (`GET/POST /api/v1/appointments`, `PATCH /api/v1/appointments/:id/reschedule`, `POST /api/v1/appointments/:id/cancel`).
  - `apps/api/crm.ts` — added `draft_versions` and `appointments` to `/api/v1/privacy`.
  - `.env.example` & `compose.yaml` — added `WHATSAPP_APPROVED=false`.
  - `apps/web/leads.tsx` — rendered WhatsApp channel icon and on-demand **Calendar appointments** panel in Outreach.
  - `docs/openapi.json` & `docs/integrations.md` — documented WhatsApp Business, draft/approval versioning, and calendar appointment endpoints.
  - `tests/outreach_m5.test.ts` — added MySQL regression test covering all M5 acceptance scenarios.

### Behavior delivered and how to reproduce it with fictional data

1. Point `DATABASE_URL` and `TEST_DATABASE_URL` to a fresh disposable MySQL database ending in `_test` (`127.0.0.1:33719/astra_test`) with `DEMO=true` and production credentials cleared.
2. Run `npm run migrate`, `npm run build`, `npm run e2e`, and `npm test`.
3. `tests/outreach_m5.test.ts` verifies WhatsApp Business draft creation, edit invalidating v1 approval and creating v2, quiet hours blocking `06:00Z` sends, concurrent `dispatch` claiming once, `uncertain` delivery held without auto-retry and reconciled via `delivered` receipt, repeat receipt idempotency, objection (`opted out`) stopping WhatsApp and suppressing phone/email, bounce, reply, cancellation, and calendar booking idempotency, rescheduling, and cancellation.

### Commands and results

Executed in exact CI order against a freshly recreated empty `127.0.0.1:33719/astra_test` database with `DEMO=true` and production/relay/super-admin env vars cleared:

| Command | Result | Details |
|---|---|---|
| `npm.cmd run lint` | Passed | 0 errors, 0 warnings |
| `npm.cmd run typecheck` | Passed | 0 errors |
| `npm.cmd run migrate` | Passed | Applied `0001` through `0007` cleanly on empty DB (upgrade path from `0001`–`0006` also verified) |
| `npm.cmd run build` | Passed | Vite built `dist/` (10 nonempty files, 0 symlinks, 0 `.env*`/`*.pem`/`*.key`) |
| `npm.cmd run e2e` | Passed | **3 passed, 0 failed** (`workspace at 1440`, `768`, `390`) |
| `npm.cmd test` | Passed | **16 passed, 0 failed, 0 skipped** (`domain.test.ts`, `intake.test.ts`, `mysql.test.ts`, `production.test.ts`, `routing.test.ts`, `adapters.test.ts`, `research.test.ts`, `outreach_m5.test.ts`) |
| `git diff --check` | Passed | 0 whitespace/conflict issues |

### Database changes, rollout controls and recovery procedure

- **Database changes**: Additive migration `202612310007_outreach_whatsapp_calendar` (appended `'whatsapp'` to `campaigns.channel` ENUM; added `draft_versions` and `appointments`).
- **Rollout controls**: `DELIVERY_ENABLED=false`, `LINKEDIN_APPROVED=false`, and `WHATSAPP_APPROVED=false` remain off by default.
- **Recovery procedure**: Disable live delivery via env flags without schema changes; existing email/LinkedIn campaigns are unaffected.

### Connector status and remaining access requirements

- **Email / LinkedIn / WhatsApp Business / Calendar**: **fixture verified** locally. Live delivery requires `DELIVERY_ENABLED=true`, `DELIVERY_URL`, `DELIVERY_KEY`, `VERIFIED_SENDER`, `LINKEDIN_APPROVED=true`, and/or `WHATSAPP_APPROVED=true`.

### Remote revision, run URL and result

- **Local only** (not pushed). `origin/main` remains at `0b2ac1a`.

### Unresolved risks and exact next action

- **Unresolved risks**:
  - Local working tree holds uncommitted M0–M5 changes; review and commit on a feature branch before requesting GitHub Actions CI verification.
- **Exact next action**: Begin **M6 — Agency service delivery** (preserve `Suspect → Prospect → Approach → Negotiation → Closure → Order`; add quote versions, discount authority, acceptance evidence, idempotent order handoff generating scoped briefs for design/web/advertising/SEO/social/video/print/retention, and duplicate signed event creating one project, one kickoff, and one draft invoice with approval controls).

---

## M6 — Agency service delivery (2026-12-31)

### Scope and acceptance scenarios

- Preserve the 6-stage pipeline (`Suspect → Prospect → Approach → Negotiation → Closure → Order`).
- Add versioned quotes (`quotes` with `UNIQUE(w, quoteNumber, versionNo)`), editor discount authority (`<= 10%`; discounts `> 10%` created by editors require owner approval via `POST /api/v1/quotes/:id/approve-discount`), and acceptance evidence (`POST /api/v1/quotes/:id/accept`).
- Generate scoped service briefs (`buildScopedBrief`) tailored to all 8 agency service lines: `design`, `web`, `advertising`, `seo`, `social`, `video`, `print`, and `retention`.
- Enforce idempotent order handoff: concurrent or replayed signed events create **one project** (`UNIQUE(w, quoteId)`), **one kickoff** (`UNIQUE(w, projectId)`), and **one draft invoice** (`UNIQUE(w, quoteId)`), and advance the company to `Order` / `won`.
- Keep billing (`POST /api/v1/invoices/:id/approve-billing`), publication, and ad spend (`POST /api/v1/projects/:id/approve-controls`) off by default and owner-approval-controlled.

### Starting revision and changed files

- **Remote (`origin/main`)**: `0b2ac1a` (unchanged; local only).
- **Changed/added files for M6**:
  - `database/migrations/202612310008_agency_service_delivery/migration.sql` — additive migration creating `quotes`, `projects`, `project_kickoffs`, and `draft_invoices`.
  - `packages/shared/index.ts` — added `serviceLines`, `quoteSchema`, `quoteAcceptSchema`, and `buildScopedBrief(...)`.
  - `apps/api/delivery.ts` — implemented `GET /api/v1/delivery`, `POST /api/v1/quotes`, `POST /api/v1/quotes/:id/approve-discount`, `POST /api/v1/quotes/:id/accept`, `POST /api/v1/invoices/:id/approve-billing`, and `POST /api/v1/projects/:id/approve-controls`.
  - `apps/api/crm.ts` — mounted `deliveryCrm` and included the 4 M6 tables in `/api/v1/privacy`.
  - `apps/web/delivery.tsx` & `apps/web/main.tsx` — added the `/delivery` screen displaying quote versions, discount approval actions, projects with publish/spend approval gates, and draft invoices with billing approval.
  - `docs/openapi.json` & `docs/integrations.md` — documented all M6 delivery endpoints and approval controls.
  - `tests/delivery.test.ts` — added unit test for all 8 scoped brief templates and MySQL regression test proving quote versioning, editor vs owner discount authority, concurrent/replayed signed acceptance creating 1 project + 1 kickoff + 1 draft invoice, `Order`/`won` transition, and owner-only billing/publish/spend approvals.
  - `tests/views.spec.ts` & `docs/screens/delivery-{1440,768,390}.png` — verified `/delivery` via SPA sidebar navigation across 1440, 768, and 390 px viewports.

### Behavior delivered and how to reproduce it with fictional data

1. Point `DATABASE_URL` and `TEST_DATABASE_URL` to a fresh disposable MySQL database ending in `_test` (`127.0.0.1:33719/astra_test`) with `DEMO=true` and production credentials cleared.
2. Run `npm run migrate`, `npm run build`, `npm run e2e`, and `npm test`.
3. `tests/delivery.test.ts` verifies editor v1 (5% discount, approved), editor v2 (20% discount, `pending_discount_approval`, supersedes v1, blocked from acceptance until owner approves), concurrent + replayed signed acceptance creating exactly 1 project, 1 kickoff, and 1 draft invoice (`INR 160,000`), and owner-only approval of billing, publication, and ad spend.

### Commands and results

Executed in exact CI order against a freshly recreated empty `127.0.0.1:33719/astra_test` database with `DEMO=true` and production/relay/super-admin env vars cleared:

| Command | Result | Details |
|---|---|---|
| `npm.cmd run lint` | Passed | 0 errors, 0 warnings |
| `npm.cmd run typecheck` | Passed | 0 errors |
| `npm.cmd run migrate` | Passed | Applied `0001` through `0008` cleanly on empty DB (upgrade path from `0001`–`0007` also verified) |
| `npm.cmd run build` | Passed | Vite built `dist/` (10 nonempty files, 0 symlinks, 0 `.env*`/`*.pem`/`*.key`) |
| `npm.cmd run e2e` | Passed | **3 passed, 0 failed** (`workspace at 1440`, `768`, `390`, including `/enquiries` and `/delivery`) |
| `npm.cmd test` | Passed | **18 passed, 0 failed, 0 skipped** (`domain`, `intake`, `mysql`, `production`, `routing`, `adapters`, `research`, `outreach_m5`, `delivery`) |
| `git diff --check` | Passed | 0 whitespace/conflict issues |

### Database changes, rollout controls and recovery procedure

- **Database changes**: Additive migration `202612310008_agency_service_delivery` (4 new workspace-scoped tables; zero alterations to existing tables).
- **Rollout controls**: Billing, publication, and ad spend default to unapproved (`draft`, `publishApproved=0`, `spendApproved=0`) and require explicit owner approval.
- **Recovery procedure**: Schema is strictly additive; reverting application code leaves all existing CRM data intact.

### Connector status and remaining access requirements

- **Service delivery (quotes, projects, kickoffs, draft invoices)**: **fixture verified** locally. External e-sign, invoicing, and publishing relays remain disabled by default.

### Remote revision, run URL and result

- **Local only** (not pushed). `origin/main` remains at `0b2ac1a`.

### Unresolved risks and exact next action

- **Unresolved risks**:
  - Local working tree holds uncommitted M0–M6 changes; review and commit on a feature branch before requesting GitHub Actions CI verification.
- **Exact next action**: Begin **M7 — Attribution and client reporting** (reconcile source events, unique enquiries, assignments, accepted leads, response time, meetings, signed deals, invoices and receipts; show missing data and attribution rules; prove event replay leaves totals unchanged; provide role-limited reports and prove client A cannot view, export, or infer client B's results).

---

## M7 — Attribution and client reporting (2027-01-01)

### Scope and acceptance scenarios

- Reconcile source events (`intake_events`), unique enquiries, rep assignments, fallback queue, accepted leads, average response SLA target, non-cancelled meetings, signed deals, draft invoices, and idempotent payment receipts (`payment_receipts` with `UNIQUE(w, receiptKey)`).
- Surface explicit attribution rules (`first_touch` / `last_touch`), source breakdown, and transparent `missingData` callouts (missing UTM tags, missing SLA deadlines, unsigned/unpaid receipts).
- Prove that replaying intake events and payment receipts leaves reconciled totals unchanged.
- Support freezing reporting periods (`report_snapshots`) and requiring explicit owner approval (`POST /api/v1/reports/snapshots/:id/approve`) before sharing.
- Enforce role-limited reporting (`member` sees redacted financial totals and gets `403` on `/api/v1/reports/export`) and strict cross-client isolation (Client B cannot view, export, or infer Client A's totals, snapshots, or receipts).

### Starting revision and changed files

- **Local branch**: `feat/m0-m6-marketing-automation` (HEAD `ccc1dd90`, uncommitted M7 changes; `origin/main` at `0b2ac1a`).
- **Changed/added files for M7**:
  - `database/migrations/202612310009_attribution_reporting/migration.sql` — additive migration creating `report_snapshots` and `payment_receipts`.
  - `packages/shared/index.ts` — added `attributionRules`, `reportSnapshotSchema`, and `paymentReceiptSchema`.
  - `apps/api/reports.ts` — implemented `GET /api/v1/reports/attribution`, `POST /api/v1/reports/snapshots`, `GET /api/v1/reports/snapshots/:id`, `POST /api/v1/reports/snapshots/:id/approve`, `GET /api/v1/reports/export`, and `POST /api/v1/invoices/:id/receipts`.
  - `apps/api/crm.ts` — mounted `reportsCrm` and added `report_snapshots` and `payment_receipts` to `/api/v1/privacy`.
  - `apps/web/reports.tsx` & `apps/web/main.tsx` — added the `/reports` screen showing reconciled funnel metrics, attribution breakdown, role-limited financial redaction notice, missing-data flags, and frozen snapshots with owner share approval.
  - `docs/openapi.json` & `docs/integrations.md` — documented all M7 reporting, snapshot, and receipt endpoints.
  - `tests/reports.test.ts` — added MySQL regression test proving full funnel reconciliation, replay invariance on intake + receipts, frozen snapshots + owner share approval, role-limited member redaction + `403` export block, and Client A vs Client B isolation.
  - `tests/views.spec.ts` & `docs/screens/reports-{1440,768,390}.png` — verified `/reports` via SPA sidebar navigation across 1440, 768, and 390 px viewports.

### Behavior delivered and how to reproduce it with fictional data

1. Point `DATABASE_URL` and `TEST_DATABASE_URL` to a fresh disposable MySQL database ending in `_test` (`127.0.0.1:33719/astra_test`) with `DEMO=true` and production credentials cleared.
2. Run `npm run migrate`, `npm run build`, `npm run e2e`, and `npm test`.
3. `tests/reports.test.ts` populates Client A's full funnel (intake → meeting → quote → acceptance → payment receipt), verifies reconciled totals, replays both the intake event and payment receipt verifying totals stay unchanged, freezes and owner-approves a snapshot, verifies member redaction and `403` on export, and verifies Client B sees 0 totals, `404` on Client A's snapshot, and empty export.

### Commands and results

Executed in exact CI order against a freshly recreated empty `127.0.0.1:33719/astra_test` database with `DEMO=true` and production/relay/super-admin env vars cleared:

| Command | Result | Details |
|---|---|---|
| `npm.cmd run lint` | Passed | 0 errors, 0 warnings |
| `npm.cmd run typecheck` | Passed | 0 errors |
| `npm.cmd run migrate` | Passed | Applied `0001` through `0009` cleanly on empty DB (upgrade path from `0001`–`0008` also verified) |
| `npm.cmd run build` | Passed | Vite built `dist/` (10 nonempty files, 0 symlinks, 0 `.env*`/`*.pem`/`*.key`) |
| `npm.cmd run e2e` | Passed | **3 passed, 0 failed** (`workspace at 1440`, `768`, `390`, including `/reports`) |
| `npm.cmd test` | Passed | **19 passed, 0 failed, 0 skipped** (`domain`, `intake`, `mysql`, `production`, `routing`, `adapters`, `research`, `outreach_m5`, `delivery`, `reports`) |
| `git diff --check` | Passed | 0 whitespace/conflict issues |

### Database changes, rollout controls and recovery procedure

- **Database changes**: Additive migration `202612310009_attribution_reporting` (2 new workspace-scoped tables).
- **Rollout controls**: Frozen snapshots default to `frozen` and require explicit owner approval (`approved_to_share`) before external sharing.
- **Recovery procedure**: Strictly additive schema; reverting application code leaves all existing CRM and delivery data unaffected.

### Connector status and remaining access requirements

- **Attribution & client reporting**: **fixture verified** locally against MySQL.

### Remote revision, run URL and result

- **Local only** (M0–M6 committed locally at `ccc1dd90` on `feat/m0-m6-marketing-automation`; M7 uncommitted locally; push pending interactive GitHub authentication). `origin/main` remains at `0b2ac1a`.

### Unresolved risks and exact next action

- **Unresolved risks**:
  - Push to GitHub remains blocked on interactive GitHub credentials in this non-interactive shell.
- **Exact next action**: Begin **M8 — Additional eligible channels** (prioritize requested eligible channels with documented permissions, fixtures, field mapping, revocation handling, manual fallback, and explicit marking of unavailable integrations), or commit M7 and push the branch interactively.

---

## M8 — Additional eligible channels (2027-01-01)

### Scope and acceptance scenarios

- Publish an explicit **Eligible Channel Catalog** (`GET /api/v1/channels/catalog`) covering LinkedIn Lead Sync, QR Event Capture, Approved Manual/Batch Import, Organic Social Inboxes, YouTube Referrals, Opt-in Website Chat, Permitted Regional Ad Platforms, and Licensed Business Portals — with documented client permissions, revocation handling, manual fallbacks, and explicit `unavailable` status for unapproved/unimplemented integrations.
- Implement **LinkedIn Lead Sync** (`POST /intake/linkedin-leads`) and **QR Event Capture** (`POST /intake/qr-event`) as independent, fixture-verified connectors with form mapping, field normalization, idempotent replay, quarantine, and isolated token revocation (`paused_auth` → `503` without affecting other connectors).
- Implement **Approved Batch Import** (`POST /api/v1/enquiries/import`) as the permission-evidenced manual fallback for paused or unavailable channels, enforcing workspace suppressions and idempotent replay.

### Starting revision and changed files

- **Local branch**: `feat/m0-m6-marketing-automation` (HEAD `ccc1dd90`, uncommitted M7 + M8 changes; `origin/main` at `0b2ac1a`).
- **Changed/added files for M8**:
  - `packages/shared/index.ts` — extended `adapterConnectors` with `linkedin_lead_sync` and `qr_event`; added `linkedinLeadSchema`, `qrEventLeadSchema`, `approvedImportSchema`, and `channelCatalog`.
  - `apps/api/adapters.ts` — added LinkedIn Lead Sync and QR Event normalizers and intake routes (`/intake/linkedin-leads`, `/intake/qr-event`), `GET /api/v1/channels/catalog`, and `POST /api/v1/enquiries/import`.
  - `apps/web/enquiries.tsx` — surfaced **Eligible channel availability** clearly marking `Fixture verified` vs `Unavailable` channels, required permissions, and manual fallbacks.
  - `docs/openapi.json` & `docs/integrations.md` — documented all M8 endpoints, channel permissions, revocation behavior, and manual fallbacks.
  - `tests/channels_m8.test.ts` — added MySQL regression test proving channel catalog availability markers, LinkedIn Lead Sync & QR Event intake + replay, isolated revocation pausing only `linkedin_lead_sync`, and Approved Batch Import honoring suppressions and replay idempotency.

### Behavior delivered and how to reproduce it with fictional data

1. Point `DATABASE_URL` and `TEST_DATABASE_URL` to a fresh disposable MySQL database ending in `_test` (`127.0.0.1:33719/astra_test`) with `DEMO=true` and production credentials cleared.
2. Run `npm run migrate`, `npm run build`, `npm run e2e`, and `npm test`.
3. `tests/channels_m8.test.ts` inspects `/api/v1/channels/catalog`, connects and ingests LinkedIn Lead Sync and QR Event fixtures, triggers a `401` token revocation on `linkedin_lead_sync` (`paused_auth` → `503`) while `qr_event` continues ingesting (`201`), and runs an approved batch import containing one valid lead and one suppressed email (1 imported, 1 declined; replay yields 0 imported, 2 duplicates).

### Commands and results

Executed in exact CI order against a freshly recreated empty `127.0.0.1:33719/astra_test` database with `DEMO=true` and production/relay/super-admin env vars cleared:

| Command | Result | Details |
|---|---|---|
| `npm.cmd run lint` | Passed | 0 errors, 0 warnings |
| `npm.cmd run typecheck` | Passed | 0 errors |
| `npm.cmd run migrate` | Passed | Applied `0001` through `0009` cleanly on empty DB (no schema change required for M8) |
| `npm.cmd run build` | Passed | Vite built `dist/` (10 nonempty files, 0 symlinks, 0 `.env*`/`*.pem`/`*.key`) |
| `npm.cmd run e2e` | Passed | **3 passed, 0 failed** (`workspace at 1440`, `768`, `390`) |
| `npm.cmd test` | Passed | **20 passed, 0 failed, 0 skipped** (`domain`, `intake`, `mysql`, `production`, `routing`, `adapters`, `research`, `outreach_m5`, `delivery`, `reports`, `channels_m8`) |
| `git diff --check` | Passed | 0 whitespace/conflict issues |

### Database changes, rollout controls and recovery procedure

- **Database changes**: None required (`connector_accounts`, `connector_form_maps`, and `enquiries` use `VARCHAR(40)` for `connector`).
- **Rollout controls**: New connectors remain unconfigured until explicitly created by a workspace owner; unavailable integrations are explicitly marked `unavailable` and expose no live endpoints.
- **Recovery procedure**: Pause individual connectors via `POST /api/v1/connectors/:id/pause` and switch operators to `POST /api/v1/enquiries/import` manual fallback.

### Connector status and remaining access requirements

- **LinkedIn Lead Sync**: **fixture verified** (live requires LinkedIn Marketing Developer Platform `r_marketing_leadgen_automation` approval).
- **QR Event Capture**: **fixture verified**.
- **Approved Batch Import**: **fixture verified** (manual fallback).
- **Organic Social Inboxes / YouTube Referrals / Opt-in Chat / Regional Ad Platforms / Licensed Business Portals**: **unavailable** (explicitly marked in catalog & UI; use `tagged_website` or `approved_import` manual fallback).

### Remote revision, run URL and result

- **Local only** (M0–M6 committed locally at `ccc1dd90` on `feat/m0-m6-marketing-automation`; M7 + M8 uncommitted locally). `origin/main` remains at `0b2ac1a`.

### Unresolved risks and exact next action

- **Unresolved risks**:
  - Push to GitHub remains blocked on interactive GitHub credentials in this non-interactive shell.
- **Exact next action**: Begin **M9 — Operations and transferable release** (prove clean install, upgrade, tenant isolation, audited exports, retention & erasure, backup restore, worker recovery, monitoring/reconcile-before-restart, rollback, and prepare the sanitized handover pack: component inventory, licence review list, operator manual, test evidence, and outstanding rights & dependencies).

---

## M9 — Operations and transferable release (2027-01-01)

### Scope and acceptance scenarios

- Prove clean installation, additive upgrade path (`0001`–`0009`), tenant isolation, audited exports (`privacy.export`, `enquiries.export`, `reports.export`), audit retention purge and full contact + linked-enquiry erasure (preserving suppression hashes), backup/restore round-trip verification, worker lease recovery, monitoring (`GET /health`, owner-only `GET /api/v1/ops/status`), pending-send reconciliation before restart (`POST /api/v1/ops/reconcile-pending`), transient MySQL deadlock retry in `tx(...)`, and rollback documentation.
- Prepare the sanitized transferable release handover pack (`docs/HANDOVER.md`) with component inventory, direct dependency licence review list, operator manual, reproducible test evidence, outstanding rights/external dependencies, and explicit notation that zero live pilot outcomes exist yet.

### Starting revision and changed files

- **Local branch**: `feat/m0-m6-marketing-automation` (HEAD `ccc1dd90`, uncommitted M7 + M8 + M9 changes; `origin/main` at `0b2ac1a`).
- **Changed/added files for M9**:
  - `apps/api/db.ts` — added bounded 3-attempt retry on transient InnoDB `ER_LOCK_DEADLOCK` (`1213`) inside `tx(...)`.
  - `apps/api/outreach.ts` — added `reconcilePendingSends(w)` to hold in-flight `sending` campaigns/attempts as `uncertain` prior to restart.
  - `apps/api/crm.ts` — added audit logging to `GET /api/v1/privacy`, extended `POST /api/v1/contacts/:id/erase` to anonymize linked `enquiries` while retaining `suppressions`, and added owner-only `GET /api/v1/ops/status` and `POST /api/v1/ops/reconcile-pending`.
  - `docs/openapi.json` — documented `/api/v1/ops/status` and `/api/v1/ops/reconcile-pending`.
  - `docs/HANDOVER.md` — authored the sanitized transferable release handover pack (component inventory, direct dependency licence review, operator manual, test evidence, outstanding rights & dependencies, and pilot status).
  - `tests/operations_m9.test.ts` — added MySQL regression test proving monitoring, owner-only ops access, expired worker outbox lease recovery, pre-restart pending-send reconciliation preventing double-sends, audited exports, contact + enquiry erasure with retained suppressions, retention purge, and backup/restore round-trip verification.

### Behavior delivered and how to reproduce it with fictional data

1. Point `DATABASE_URL` and `TEST_DATABASE_URL` to a fresh disposable MySQL database ending in `_test` (`127.0.0.1:33719/astra_test`) with `DEMO=true` and production credentials cleared.
2. Run `npm run lint`, `npm run typecheck`, `npm run migrate`, `npm run build`, `npm run e2e`, `npm test`, and `git diff --check`.
3. `tests/operations_m9.test.ts` verifies `/health` and owner-only `/api/v1/ops/status`, simulates a crashed worker outbox lease and recovers it cleanly, reconciles an in-flight `sending` campaign to `uncertain` before restart and confirms `dispatch` will not double-send it, confirms `privacy.export` audit logging, erases a contact + linked enquiry while retaining suppression hashes, purges aged audit rows via `retentionDays`, and verifies a backup/restore round-trip.

### Commands and results

Executed in exact CI order against a freshly recreated empty `127.0.0.1:33719/astra_test` database with `DEMO=true` and production/relay/super-admin env vars cleared:

| Command | Result | Details |
|---|---|---|
| `npm.cmd run lint` | Passed | 0 errors, 0 warnings |
| `npm.cmd run typecheck` | Passed | 0 errors |
| `npm.cmd run migrate` | Passed | Applied `0001` through `0009` cleanly on empty DB |
| `npm.cmd run build` | Passed | Vite built `dist/` (10 nonempty files, 0 symlinks, 0 `.env*`/`*.pem`/`*.key`) |
| `npm.cmd run e2e` | Passed | **3 passed, 0 failed** (`workspace at 1440`, `768`, `390`) |
| `npm.cmd test` | Passed | **21 passed, 0 failed, 0 skipped** (all 12 test files executed against MySQL) |
| `git diff --check` | Passed | 0 whitespace/conflict issues |

### Database changes, rollout controls and recovery procedure

- **Database changes**: None in M9 (all 9 migrations `0001`–`0009` are additive and verified).
- **Rollout controls**: Live AI, live delivery, live ad/channel connectors, billing/publish/spend controls, and repo n8n templates remain off by default.
- **Recovery procedure**: Full operator upgrade, pre-restart reconciliation, backup/restore, and rollback procedures are documented in `docs/HANDOVER.md`.

### Connector status and remaining access requirements

- All implemented connectors (`first_party_form`, `google_ads`, `meta_lead_ads`, `tagged_website`, `linkedin_lead_sync`, `qr_event`, `approved_import`, email/LinkedIn/WhatsApp/calendar) are **fixture verified** locally.
- Sandbox and live operation require client-owned credentials, platform app approvals, TLS hosting, and secret management as itemized in `docs/HANDOVER.md`.
- **Independent pilot outcomes**: 0 recorded (no live pilots executed yet).

### Remote revision, run URL and result

- **Local only** (`feat/m0-m6-marketing-automation` has M0–M6 committed at `ccc1dd90`, and M7–M9 uncommitted locally; push to `ci360degreesahmedabad-ctrl/ci-marketing` awaits interactive GitHub authentication). `origin/main` remains at `0b2ac1a`.

### Unresolved risks and exact next action

- **Unresolved risks**:
  - Push to GitHub and GitHub Actions CI verification remain pending interactive GitHub authentication on this workstation.
  - Full transitive dependency SBOM/licence audit, formal IP transfer documentation, production hosting/TLS setup, and two independent live pilot outcomes are still required prior to commercial release or valuation.
- **Exact next action**: Commit M7–M9 on the feature branch, push interactively to `https://github.com/ci360degreesahmedabad-ctrl/ci-marketing`, open a pull request into `main`, and monitor GitHub Actions (`ci-release.yml`) until green.

---

## D1 — Google Lead Discovery, n8n, Claude & Local Runtime (2027-01-01)

- **Status:** `fixture verified` & `local runtime verified` (live external providers & real website intentionally disconnected)
- **Scope delivered:**
  - Retired legacy Antigravity `google_search` path (`apps/api/ai.ts`, `apps/api/research.ts`, `apps/api/leads.ts`, `apps/web/discovery.tsx`); `google: true` returns `422` migration error, legacy queued jobs fail with `410`.
  - Added additive migration `202701010004_d1_google_lead_discovery` (`data_sources`, `source_records`, `source_sync_batches`, `discovery_idempotency`, `discovery_row_results`, `google_ads_bindings`, `google_ads_test_receipts`).
  - Implemented `apps/api/google-leads.ts`: source catalog, CSV import, `POST /automation/source-batches` (`sources` machine scope), deterministic server-side scoring (30/20/20/10/20), `GET /api/v1/discovery/runs/:id`, `Idempotency-Key` support on `POST /api/v1/discovery`, and native `POST /webhooks/google-ads/:bindingId` with isolated test receipts.
  - Added `n8n/source-sync.json`, updated `n8n/prepare.mjs` (6 workflows for native & docker), and added `scripts/local.mjs` (`local:up`, `local:status`, `local:down`, `doctor`) + `npm run test:lead-discovery`.
  - Updated `apps/web/discovery.tsx` with Google Cloud index selector, city/industry filters, `Require explicit buying intent`, and clear `Demo · fictional directory` labelling.
  - Documented full D1 proof and live setup checklist in `docs/GOOGLE-LEAD-AUTOMATION.md`.
- **Verification results (local only — not pushed):**
  - `npm run lint`: passed (0 errors)
  - `npm run typecheck`: passed (0 errors)
  - `npm run build`: passed
  - `npm run test:lead-discovery`: **2 / 2 passed** (6-row paginated search: 2 new [80, 70], 1 duplicate, 1 blocked, 1 fetch_failed, 1 quarantined; 51-row source sync; zero-result brief; Google Ads test receipt)
  - `npm test` (clean `astra_test`, all 13 migrations): **26 / 26 passed** (0 failed, 0 skipped)
  - `node n8n/prepare.mjs native|docker <workspace>`: generated all 6 inactive templates cleanly
- **Limitations & next owner decision:**
  - Live Google Cloud Discovery Engine, live Anthropic Claude, live Google Ads HTTPS webhook, and the real agency website remain disconnected by design.
  - **Next decision needed:** Confirm whether to (1) review and push these local D1 changes to a feature branch on GitHub, or (2) provide a licensed supplier CSV / Google Cloud project ID & servingConfig to run a sandbox test.

## Dashboard discovery verification

Replaced local-only indexed lookup in live mode and the unconditional fetch failure. Added Google Cloud search, per-source permissions, revision checks, bounded company extraction, protected source import, dashboard results and the isolated n8n browser test. Verified two new fictional candidates with scores 80 and 70 and a separate duplicate run. The provider contract check exercised two Google requests, two fixture pages and two Claude requests. Live credentials and provider validation remain outstanding.
