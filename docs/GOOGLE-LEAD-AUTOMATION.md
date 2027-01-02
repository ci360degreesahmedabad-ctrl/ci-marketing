# CI360Degrees Google Lead Discovery, n8n & Ads Automation (D1)

Dated proof & operator guide for Phase **D1** (`docs/CI360-SAAS-MASTER-PROMPT.md`).

## 1. Three Owner Starting Points

| Dashboard Action | Source of Records | Pipeline |
|---|---|---|
| **Find new customers → Google Cloud index** | Licensed business directory, trade association feed, or client catalog (`data_sources` / `source_records`) | Search workspace index (cap 10 records, 2 pages/company), check source license before fetch, visit approved HTTPS pages, extract evidence via Claude, compute deterministic server score (0–100), place in Review |
| **Research approved URLs** | Up to 6 exact public HTTPS pages supplied by the workspace owner | Same approved-host, robots.txt, and evidence verification pipeline |
| **Connect Google Ads lead forms** | Native Google Ads lead form webhook (`POST /webhooks/google-ads/:bindingId`) | Validates per-binding `google_key` and lossless string `form_id`, isolates `is_test:true` to `google_ads_test_receipts`, blocks live intake in demo mode |

### Retired Legacy Path
- The legacy Antigravity `google_search` crawling-seed path (`discoverPages` / `approvedResults` / `google: true`) has been **permanently retired** per Google Maps Platform and Gemini grounding terms.
- Any `POST /api/v1/discovery` call with `google: true` fails with `422` and an actionable migration message. Any previously queued legacy `google: true` job fails with `410`.

## 2. Reproducible Local Verification (`npm run test:lead-discovery`)

Run against a disposable `_test` MySQL schema with `DEMO=true`:

```powershell
npm.cmd run test:lead-discovery
```

### Verified 6-Row Paginated Search Reconciliation (2 pages of 3 via n8n callback)

| Row | Condition | Observed Outcome | Score |
|---|---|---|---|
| A | Riverpack Cartons (`riverpack.example`) with sector, Ahmedabad, and `sales@riverpack.example` | `new` (Review) | **80** (`30+20+20+10+0`, high fit, intent unknown) |
| B | Same verified company & domain as A from another source record | `duplicate` (linked to A, 0 extra extraction) | 0 |
| C | Lotus Boxes (`lotusboxes.example`) with sector, Ahmedabad, identity only | `new` (Review) | **70** (`30+20+20+0+0`, needs review, no contact) |
| D | License revoked after indexing (`licenseStatus='revoked'`) | `blocked` (stopped before any page fetch) | 0 |
| E | Approved page unavailable after bounded retries | `fetch_failed` (`retryable: true`) | 0 |
| F | Fabricated email returned by AI with no supported evidence | `quarantined` | 0 |

- **Run status:** `partial` · **Matched:** 6 · **New:** 2 · **Duplicate:** 1 · **Blocked:** 1 · **Fetch failed:** 1 · **Quarantined:** 1
- **Idempotency:** Same `Idempotency-Key` + same request returns the original `runId` (`duplicate: true`); same key with changed filters returns `409`. Replaying `POST /automation/discover` returns `duplicate: true` with zero extra jobs.
- **Zero-result brief:** Searching for an unrelated industry/city (`Aerospace turbines in Reykjavik`) returns `status: complete`, `matched: 0`, and zero extraction calls.
- **Source sync (`POST /automation/source-batches`, `n8n/source-sync.json`):** 51-row sync across 2 batches (50 + 1) inserts 51 rows; exact replay returns `duplicate: true`; reused `batchId` with different payload returns `409`; second sync updates 1 changed row and inserts 1 new row.
- **Google Ads native webhook (`POST /webhooks/google-ads/:bindingId`):** Wrong `google_key` returns `401`; sending `is_test: true` (`lead_id: "fixture-lead-001"`, `form_id: 123456`) twice returns `200 {}` with **1 test receipt**, **0 real enquiries**, and **0 outreach**; live `is_test: false` is blocked (`403`) in demo mode.

## 3. Local Runtime & Setup Checklist

### Start, Status, and Stop Commands
```powershell
npm.cmd run doctor        # Check Node, .env, dist/, API /health, and n8n /healthz
npm.cmd run local:up      # Run migrations, start API + worker on http://127.0.0.1:4180
npm.cmd run local:status  # Inspect health and URLs
npm.cmd run local:down    # Stop managed local API and worker processes
```

### Generating Isolated n8n Workflows
```powershell
node n8n/prepare.mjs native <WORKSPACE_UUID>
node n8n/prepare.mjs docker <WORKSPACE_UUID>
```
Generates 6 inactive templates into `.local/n8n/<target>-<workspace>/`:
`search.json`, `delivery.json`, `events.json`, `sellbird-feed.json`, `discovery.json`, `source-sync.json`.

### Credential Names Required for Live Activation (Not Configured Locally)
- `CLAUDE_KEY` & `CLAUDE_MODEL` + `ALLOW_PAID=true` (Anthropic extraction)
- `ALLOWED_HOSTS` (explicit comma-separated approved public domains)
- `MACHINE_KEYS` (workspace-scoped SHA-256 digests for `search`, `delivery`, `events`, `sources`)
- `N8N_DISCOVERY_KEYS` (per-workspace `X-Discovery-Key` header for `discovery.json`)
- `SELLBIRD_WEBHOOK_SECRET` (HMAC-SHA256 secret for `POST /intake/sellbird/:workspaceId`)
- Google Cloud Discovery Engine serving config + read-only OAuth service account (live indexed search)
- Per-binding Google Ads `google_key` (created in Settings → Google Ads; live intake requires `DEMO=false` and reachable HTTPS)

### Verification Status Matrix
- **Fixture verified:** D1 6-row search, 51-row source-sync batches, zero-result brief, legacy `google:true` retirement, Google Ads test-receipt webhook, cross-workspace isolation (`npm run test:lead-discovery`, `npm test`, `npm run e2e`).
- **Local runtime verified:** Native Windows API (`http://127.0.0.1:4180`), local worker, local MySQL 8.0 (`127.0.0.1:33719`), local n8n (`http://127.0.0.1:5678`).
- **Provider sandbox / Live verified:** Pending explicit owner authorization, licensed supplier contract, Google Cloud project/app/servingConfig, and paid AI budget.
