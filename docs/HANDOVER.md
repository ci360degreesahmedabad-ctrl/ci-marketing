# CI360Degrees Marketing Automation — Operations & Transferable Release Handover

> **Sanitized handover document.** Contains zero production credentials, tokens, or personal data. Commercial ambition (₹1,00,00,000 transferable software and IP value) is separate from campaign income, agency turnover, development cost, and formal valuation; completing technical milestones proves only the tested capabilities documented below.

---

## 1. Component Inventory

| Layer | Paths | Purpose |
|---|---|---|
| Shared contracts | `packages/shared/index.ts` | Zod schemas, CRM stages, business-hours SLA deadline helper, 8 agency service brief templates, eligible channel catalog |
| Express API | `apps/api/app.ts`, `server.ts`, `db.ts`, `auth.ts`, `crm.ts`, `ai.ts`, `leads.ts`, `outreach.ts`, `intake.ts`, `adapters.ts`, `delivery.ts`, `reports.ts` | Authoritative tenant-isolated API (auth, CRM, first-party intake, routing/SLA, ad/QR/LinkedIn/import adapters, research & qualification, email/LinkedIn/WhatsApp/calendar outreach, quotes/projects/invoices, attribution reporting, ops monitoring) |
| Background worker | `apps/api/worker.ts` | Research job lease recovery, intake outbox processing, overdue SLA escalation, audit retention purge, expired session/token cleanup |
| Single-file host entry | `server.mjs` | Hostinger / single-process Node 24 entrypoint with super-admin demo-disable guard |
| React SPA | `apps/web/main.tsx`, `core.tsx`, `sales.tsx`, `leads.tsx`, `enquiries.tsx`, `delivery.tsx`, `reports.tsx`, `forms.tsx`, `style.css` | Responsive UI verified at 1440, 768, and 390 px |
| Database migrations | `database/schema.prisma`, `database/migrations/202612310001`–`202612310009` | 9 additive MySQL 8.4 SQL migrations with composite `(w, id)` workspace isolation |
| n8n templates (inactive) | `n8n/search.json`, `n8n/delivery.json`, `n8n/events.json` | Inactive (`active: false`) templates targeting `/automation/tick`, `/outreach/tick`, `/outreach/event` |
| CI & packaging | `.github/workflows/ci-release.yml`, `Dockerfile`, `compose.yaml` | Automated MySQL 8.4 + Playwright CI and manual `workflow_dispatch` draft release packaging |
| Automated test suites | `tests/domain.test.ts`, `mysql.test.ts`, `production.test.ts`, `intake.test.ts`, `routing.test.ts`, `adapters.test.ts`, `research.test.ts`, `outreach_m5.test.ts`, `delivery.test.ts`, `reports.test.ts`, `channels_m8.test.ts`, `operations_m9.test.ts`, `views.spec.ts` | Unit, MySQL integration, production super-admin, operational readiness, and 3-viewport Playwright E2E suites |

---

## 2. Direct Dependency Licence Review List

Audited directly from `package.json` and installed `node_modules/*/package.json` manifests. All direct runtime and development dependencies use permissive open-source licences (no copyleft GPL/AGPL direct dependencies). Run a full transitive SBOM/licence audit before commercial transfer.

| Package | Version | Scope | Licence |
|---|---|---|---|
| `@fontsource-variable/inter` | `5.2.8` | runtime | `OFL-1.1` |
| `@node-rs/argon2` | `2.2.2` | runtime | `MIT` |
| `@tanstack/react-query` | `5.90.12` | runtime | `MIT` |
| `dotenv` | `17.4.2` | runtime | `BSD-2-Clause` |
| `express` | `5.3.0` | runtime | `MIT` |
| `express-rate-limit` | `8.7.6` | runtime | `MIT` |
| `helmet` | `8.1.0` | runtime | `MIT` |
| `ipaddr.js` | `2.3.0` | runtime | `MIT` |
| `lucide-react` | `0.562.0` | runtime | `ISC` |
| `mysql2` | `3.27.0` | runtime | `MIT` |
| `parse5` | `8.1.1` | runtime | `MIT` |
| `prisma` | `6.19.3` | runtime | `Apache-2.0` |
| `react`, `react-dom`, `react-router-dom` | `19.3.1` / `7.18.8` | runtime | `MIT` |
| `robots-parser` | `3.0.1` | runtime | `MIT` |
| `tsx` | `4.23.18` | runtime | `MIT` |
| `vite` | `7.3.8` | runtime | `MIT` |
| `zod` | `4.6.7` | runtime | `MIT` |
| `@playwright/test`, `typescript` | `1.62.1` / `5.9.3` | dev | `Apache-2.0` |
| `eslint`, `prettier`, `supertest`, `@types/*`, `typescript-eslint` | pinned | dev | `MIT` |

---

## 3. Operator Manual

### Clean Installation
1. Provision Node.js 24+ and MySQL 8.4 with a dedicated least-privilege database user.
2. Copy `.env.example` to `.env`, set `DATABASE_URL`, `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_PASSWORD` (≥ 12 chars), `NODE_ENV=production`, `DEMO=false`, and `TRUST_PROXY` to the exact reverse-proxy hop count.
3. Run:
   ```sh
   npm ci
   npm run migrate
   npm run build
   ```
4. Start the API (`npm start` or `node server.mjs`) and the background worker (`npm run worker`, or `WORKER_IN_APP=true` on single-process hosts).

### Upgrade Procedure
1. **Before stopping the API/worker**, reconcile in-flight outreach sends so a restart never double-sends:
   - Call `POST /api/v1/ops/reconcile-pending` as workspace owner (transitions any `sending` campaigns/attempts to `uncertain` for provider reconciliation).
   - Check `GET /api/v1/ops/status` and confirm `pendingSends === 0`.
2. Take a full logical MySQL backup (`mysqldump --single-transaction --routines --triggers <db> > backup.sql`).
3. Deploy the new release bundle, run `npm run migrate` (all migrations `0001`–`0009` are strictly additive), and restart API + worker.
4. Verify `GET /health` returns `{"ok":true}` and `GET /api/v1/ops/status` reports healthy counts.

### Backup, Restore & Erasure
- **Backup**: Schedule encrypted daily `mysqldump --single-transaction` backups plus point-in-time binary logs in MySQL. Owners can also take audited workspace JSON snapshots via `GET /api/v1/privacy` (logged as `privacy.export`), `GET /api/v1/enquiries/export`, and `GET /api/v1/reports/export`.
- **Restore**: Restore into an isolated staging database first, run `npm run migrate`, verify row counts across `companies`, `contacts`, `enquiries`, `suppressions`, `quotes`, `projects`, and `draft_invoices`, then cut over.
- **Retention & Erasure**: Configure `retentionDays` in Workspace Settings (`POST /api/v1/settings`); the worker purges aged `audit` rows automatically. Contact erasure (`POST /api/v1/contacts/:id/erase`) anonymizes contact fields, steps, approvals, campaigns, and linked enquiries while retaining `suppressions.identityHash` so opted-out individuals are never re-contacted.

### Worker Recovery & Monitoring
- **Health**: `GET /health` (DB ping), `GET /api/v1/ops/status` (owner-only counts of `pendingSends`, `uncertainSends`, `staleJobLeases`, `staleOutboxLeases`, `pausedConnectors`, `quarantinedEvents`).
- **Worker Recovery**: Both `jobs` (15-minute lease) and `intake_outbox` (5-minute lease) automatically reclaim expired leases on the next worker cycle (`work(w)` and `processIntakeOutbox(w)`).

### Rollback Procedure
1. Reconcile pending sends (`POST /api/v1/ops/reconcile-pending`) and stop the new application version.
2. Restore the previous application build (`dist/` + `apps/` + `packages/`). Because migrations `0001`–`0009` are additive, the previous code version can run safely against the upgraded schema; for a full schema rollback, restore the pre-upgrade `mysqldump` backup.

---

## 4. Reproducible Test Evidence

Run the full repository verification gate against a fresh disposable MySQL database ending in `_test` with `DEMO=true` and production credentials cleared:

```sh
npm run lint
npm run typecheck
npm run migrate
npm run build
npm run e2e
npm test
git diff --check
```

See `docs/DEVELOPMENT-LOG.md` for timestamped local verification counts across M0–M9 (21/21 automated tests passing, 0 skipped; 3/3 Playwright E2E viewports passing).

---

## 5. Outstanding Rights, External Dependencies & Pilot Outcomes

### External Dependencies Required for Live Production
- **Hosting & TLS**: Production HTTPS reverse proxy / domain TLS, secret manager, encrypted MySQL backups, and external log/metric alerting are not provisioned by this repository.
- **AI Research**: Requires authorized Anthropic API project (`CLAUDE_KEY`, `CLAUDE_MODEL`), explicit `ALLOWED_HOSTS`, budget cap, and `ALLOW_PAID=true`.
- **Outbound Delivery**: Requires trusted HTTPS relay (`DELIVERY_URL`, `DELIVERY_KEY`), `VERIFIED_SENDER`, `DELIVERY_ENABLED=true`, and platform approvals for LinkedIn (`LINKEDIN_APPROVED=true`) and WhatsApp Business (`WHATSAPP_APPROVED=true`).
- **Ad & Channel Connectors**: Google Ads, Meta Lead Ads, LinkedIn Lead Sync, and unavailable catalog channels require client-owned OAuth/webhook credentials and platform app reviews. All adapters are currently **fixture verified** only.
- **IP & Licensing**: Obtain formal IP assignment / ownership records, third-party transitive licence review, and independent legal/valuation sign-off prior to commercial transfer.

### Independent Pilot Outcomes
- **Pilot 1**: *Not yet recorded* — no live independent pilot has been executed yet.
- **Pilot 2**: *Not yet recorded* — no live independent pilot has been executed yet.
