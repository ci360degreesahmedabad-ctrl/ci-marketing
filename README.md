# CI360Degrees Marketing Automation · Prospect Desk

See the [dashboard workflow](docs/dashboard-workflow.md) for lead discovery, n8n setup, website intake, automatic research and the shared team inbox.

Use the [Codex development prompt](docs/CODEX-DEVELOPMENT-LOOP.md) to plan, implement and verify the next feature. Set `PRODUCT_NAME` to override the display name. Existing workspace names, package identifiers, database names and the `X-Astra` header remain compatible.

A sales workspace for pipeline tracking, lead research, decision-maker profiles and approval-based outreach. The product name comes from `PRODUCT_NAME`. Node 24 serves the React build and Express API. MySQL stores all CRM and queue state.

## Start a local demo

Install Docker with Compose v2 and Node 24. From a clean checkout, run the following commands.

```sh
node tools-setup.mjs
docker compose up -d --build --wait
docker compose exec api npm run seed
```

Open http://127.0.0.1:4180 and choose **Explore demo workspace**. The setup command writes random passwords to a new local .env and refuses to overwrite an existing one. Alternatively, copy .env.example to .env, set both MySQL passwords to separate random alphanumeric strings and set DEMO=true for a demo. No provider keys are required. Demo mode gives anyone with local access the sample owner session. Use only fictional records. It disables paid AI, email verification delivery and automatic sending. Run `docker compose down` to stop while retaining the database volume.

## Native development

Use Node 24, npm and an empty MySQL 8.4 database with a dedicated account. Set DATABASE_URL in .env to `mysql://USER:PASSWORD@127.0.0.1:3306/astra`, and set DEMO=true for local development. Run these from the project root.

```sh
npm ci
npm run migrate
npm run seed
npm run build
npm start
```

Run `npm run worker` in a second terminal. Rebuild after changing the frontend. `npm run dev` watches the API. Prisma deploys the versioned SQL in database/migrations. The API uses parameterized mysql2 queries. For a fresh real workspace use a separate empty database, DEMO=false, NODE_ENV=production, HTTPS, and either a super admin or a configured account relay. Never seed production. Set the desired workspace time zone at signup. The demo is intentionally a separate environment.

## Managed Node hosting

For hosts that run one JavaScript file, such as Hostinger web apps, import the repository and use `npm run build` as the build command, `server.mjs` as the entry file and Node 24. Create an empty MySQL or MariaDB database and set these variables for a demo.

```sh
DATABASE_URL=mysql://USER:PASSWORD@127.0.0.1:3306/DATABASE
DEMO=true
NODE_ENV=development
SETUP_ON_START=true
TRUST_PROXY=1
```

URL-encode special characters in the password. SETUP_ON_START applies migrations at each start and, in demo mode, adds the sample data once. The host must supply PORT. Anyone with the address of a public demo can sign in as the sample owner, so never enter real records.
For real data, use a different empty database and these variables instead.

```sh
DATABASE_URL=mysql://USER:PASSWORD@127.0.0.1:3306/DATABASE
DEMO=false
NODE_ENV=production
SETUP_ON_START=true
WORKER_IN_APP=true
TRUST_PROXY=1
SUPER_ADMIN_EMAIL=you@example.com
SUPER_ADMIN_PASSWORD=
```

WORKER_IN_APP runs the worker inside the web process, because these hosts have no separate one. It stops whenever the host stops the app. The log shows the forwarded addresses of a request as letters, such as `A B`, where a repeated letter is the same address. Send one normal request and one with a made-up X-Forwarded-For header, then set TRUST_PROXY to the position, counted from the right, that holds the visitor in both. A wrong value makes sign-in limits count a proxy, or lets visitors avoid them.

## Super admin

With `server.mjs`, setting SUPER_ADMIN_EMAIL always turns demo mode off and production mode on, whatever DEMO and NODE_ENV say. Remove it to run a demo.

Set SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD (12 to 128 characters) and restart the API. It creates that login as the owner of a new workspace, in UTC until changed under Settings. The variables win at every start, so changing the password there and restarting replaces a lost password and signs out open sessions. Changing the email creates another super admin and leaves the earlier account as an ordinary owner. Problems are logged as `Super admin not set up`.

No email service is needed. Without ACCOUNT_RELAY, public signup is closed and Invite teammate shows a code to send privately. A new teammate enters it under **Join with invitation** and chooses a password. Under Team, the super admin can also create a 30-minute reset code for a teammate, who enters it under **Confirm code**.

## Verification and delivery

Use a separate disposable database whose name ends in `_test`. Set DATABASE_URL and TEST_DATABASE_URL to its connection string **in the test terminal only**. Run `npm run migrate`, `npm run lint`, `npm run typecheck`, `npm run build`, `npx playwright install chromium --only-shell`, `npm run e2e`, then `npm test`. E2E seeds fictional data and writes [screen captures](docs/README.md). Without TEST_DATABASE_URL, the Node test runner skips the database suite. Discard test databases between independent CI runs.

GitHub Actions checks pushes and pull requests against disposable MySQL 8.4. Manual runs on main require a version such as v1.0.0. A successful manual run creates only a draft release with a checksum and a source/build archive. Review the draft separately. Hosting is unconfigured. Rate limits count each visitor address, so set TRUST_PROXY to the exact number of trusted proxies in front of the API. Compose defaults to 1 for its nginx. Use 2 when a TLS proxy sits in front of that. No job deploys or activates integrations.

## Architecture

```mermaid
flowchart LR
  Browser --> Web[nginx] --> API[Express + Vite build]
  API --> Database[(MySQL)]
  Scheduler[n8n ticks] --> API
  Worker --> Database
  Worker --> Pages[Allowed public sources]
  Worker --> AI[Claude]
  API --> AI
  API --> Relay[Approved delivery relay]
  Relay --> Events[n8n event webhook] --> API
```

Members log sales activities. Editors also administer companies, reps, prices and shared content. Only owners manage invitations, lead rules, approvals, export and erasure. Sessions are HttpOnly with strict SameSite. Each mutation requires X-Astra and the session CSRF header. Workspace foreign keys isolate linked records. Database timestamps use UTC. The workspace zone controls calendar due dates and scheduling. Archived companies are hidden until an editor restores them from Companies with the Archived filter. Restoring does not restart stopped outreach. Revoked members lose access immediately and can be invited again. Retention purges audit history. Contact erasure anonymizes structured contact and message fields and keeps suppression hashes. Independently review free-form notes, source references, external logs and backups for personal data.

See [API examples](docs/openapi.json) and [provider setup](docs/integrations.md). The example data, sample model responses and test delivery receipts provide no proof of provider access.

## Backup and restore

Pause workers, inbound webhooks and delivery before restoring. Use a restricted directory and an encrypted backup destination. Run the following in a POSIX shell with credentials prompted by the MySQL clients.

```sh
mysqldump --single-transaction --no-tablespaces --routines --triggers -u backup -p astra > astra.sql
mysql -u admin -p -e "CREATE DATABASE astra_restore CHARACTER SET utf8mb4"
mysql -u admin -p astra_restore < astra.sql
```

Validate migrations, counts, permissions and suppression records against the restored copy. Invalidate restored sessions and tokens and reconcile any pending delivery attempts with provider records before enabling a restored database. Test restores regularly. Keep credentials, database dumps and n8n encryption keys outside the repository.

### Dashboard lead discovery

For a local dashboard with its own n8n workflow, follow the [Google and Claude setup guide](docs/GOOGLE-LEAD-AUTOMATION.md). Use `npm run demo:discovery` for the interactive demo and `npm run test:n8n` for the isolated browser test. The two sample companies are fictional.
