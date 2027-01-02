# CI360Degrees Marketing Automation

## Dashboard workflow

![Dashboard with sample companies and a researched website enquiry](screens/lead-workflow.png)

The dashboard brings two streams of work into one team inbox. A salesperson can inspect each company and see the next action. A workspace owner controls paid searches, research on incoming enquiries, and website connections.

```mermaid
flowchart TD
  B[Owner enters a customer brief] --> S{Source selection}
  S --> P[Approved public URLs]
  S --> G[Google search via Antigravity]
  P --> R[Dashboard creates a run]
  G --> R
  R --> H{Run through}
  H --> N[n8n authenticates and confirms run ID]
  H --> Q[CRM job queue]
  N --> Q
  Q --> U[Resolve and check approved pages]
  U --> C[Claude extracts facts with excerpts]
  C --> D[Validate evidence and deduplicate]
  D --> I[Team lead inbox]
  W[Website form backend] --> A[Authenticated form intake]
  A --> E[Save enquiry and check permissions]
  E --> T[Assign owner or fallback queue and deadline]
  T --> I
  T --> F{Auto-research enabled?}
  F -->|Yes| V[Check approved company homepage]
  V --> X[Save matching facts or mark needs review]
  X --> I
  I --> L[Review company or respond to enquiry]
  L --> O[Approved outreach or sales follow-up]
  O --> M[Orders, delivery and reporting]
```

### Try it in demo

1. In **Dashboard → Find new customers**, enter a brief such as “Packaging manufacturers in Ahmedabad seeking a website redesign.” Open the source selector. Demo uses sample companies even when you change the brief.
2. Click **Find sample leads**. The run goes from queued to running to complete when the worker processes it. Open **Review** to see the companies, fit scores and supporting evidence. Repeating that demo finds the same companies and counts duplicates.
3. Switch on **Auto-research**, then click **Test enquiry**. The sample website request goes through intake, routing and research without a live form. Select **Enquiries** in the team inbox and open the entry to see contact details, permission, response deadline, owner and company facts. Expand a fact to see its source text.
4. Use **All enquiries** or **Review companies** for the full lists. The dashboard shows the five most recent items for the selected tab. It refreshes every 15 seconds and more often while a job is active. The enquiry detail refreshes every 10 seconds.

### How each module works

| Module | What the team does | Result |
| --- | --- | --- |
| Dashboard | Start a one-off search, check the last run and inspect incoming work | One queue for recent companies and open enquiries, alongside pipeline metrics |
| AI leads | Save an approved source list, brief, time zone, daily start and qualification threshold | Scheduled searches stay separate from one-off runs. One-off results always go to review |
| Enquiries | Create a website binding, inspect attributed submissions and verify consent | Each accepted enquiry is immediately visible, including those without a matching company website |
| Research | Inspect extracted sector, services, location and other available company facts | Facts include a source and excerpt. Unknown fields remain missing. An editor or owner can supply a corrected homepage and retry |
| Companies | Approve a candidate, review evidence, manage contacts and log actions | Duplicate domains are tracked. Identity conflicts stay in review. Sales stages run from Suspect through Order |
| Team | Invite users, maintain sales representatives, configure capacity and response hours | Members of the same workspace share visibility. Rep assignment determines responsibility. Another workspace cannot see these results |
| Outreach | Draft an email, LinkedIn or WhatsApp sequence and review consent | Delivery requires approval, channel configuration and permission. Neither a search nor a website submission automatically sends a campaign |
| Sellbird | Open the dashboard’s sales playbooks and signed event feed | Sales staff can log calls, WhatsApp and email follow-ups against feed entries |
| News and Resources | Share relevant news, proposals and sales assets | Staff can use the same references when preparing proposals |
| Delivery | Prepare quotes, record acceptance and manage projects and invoices | Commercial actions retain existing approval controls |
| Reports | Review attribution, conversions and delivery performance | Owners can freeze approved client snapshots |

### Connect your website later

Open **Dashboard → Connect website**. Create a binding using a unique form ID such as `agency-quote`, a label and an optional default representative. Copy the endpoint and the one-time token. A binding is a credential for a website backend, not proof that the site has sent an event.

Configure the website server or a private integration to POST JSON to `/intake/forms` on the public HTTPS CRM domain. Use `Authorization: Bearer <token>` and `Content-Type: application/json`. Never expose this token to browser JavaScript. The dashboard shows a copyable endpoint and example payload.

```json
{
  "eventId": "form-2027-001",
  "formId": "agency-quote",
  "occurredAt": "2027-01-01T09:15:00.000Z",
  "contact": {
    "name": "Mira Shah",
    "email": "sales@westportdemo.example",
    "company": "Westport Demo",
    "website": "https://westportdemo.example"
  },
  "service": "Website redesign",
  "purpose": "respond_to_quote",
  "marketingOptIn": false
}
```

Use actual submission values and the submission time in UTC. Keep the same ID, time and payload on retries. A replay returns the original enquiry. A conflicting payload is quarantined. The workspace comes from the binding. Give each site its own credential. Revoke and replace a lost token.

**Automatic research** applies to new eligible enquiries after activation. It uses the company website hostname, falling back to the email domain. Only the homepage is read. Personal email providers, missing websites, unapproved hosts and insufficient evidence require review. A submission is useful even without research. The response queue runs independently. Turning the setting off stops automatic scheduling for new arrivals. Withdrawal cancels research and clears attached research results.

### Connections required for live use

| Connection | Configuration | Acceptance check |
| --- | --- | --- |
| MySQL and worker | Back up the database, apply migrations with `npm run migrate`, build the frontend and run the API plus one worker. A single-process host can use `WORKER_IN_APP=true` instead of a separate worker | Queued jobs progress and the website intake is still available when AI is unavailable |
| Claude | Set `CLAUDE_KEY`, `CLAUDE_MODEL`, exact permitted `ALLOWED_HOSTS` and a daily `MAX_AI_CALLS` budget on the API and worker. Set `ALLOW_PAID=true` only with budget approval and disable demo for live work | A permitted page produces verifiable business evidence. No match is a valid result |
| Optional Google discovery | Set `GEMINI_API_KEY` and `ANTIGRAVITY_AGENT` to an enabled managed agent ID. Select **Google search via Antigravity** | Up to four approved URLs pass the host filter before Claude reads them. Use only public business criteria in the search brief |
| n8n | Set `N8N_URL`, optional `N8N_INTERNAL_URL`, scoped `MACHINE_KEYS` and `N8N_DISCOVERY_KEYS` as described below | One dashboard run produces one job, even if n8n repeats the callback |
| Website | Later, create a form binding, connect its server, and turn on research | One real submission appears once with its owner and deadline |

The Google integration uses the [managed Antigravity agent](https://ai.google.dev/gemini-api/docs/antigravity-agent) through the [Interactions API](https://ai.google.dev/gemini-api/docs/interactions-overview). It sends the business brief and approved hosts to Google. The app validates URLs before fetching them. Claude receives public page text and the research instruction. The website research path excludes the visitor’s message, email and phone from the AI request. Only check sources you have permission to use. This integration does not sign into or scrape private social profiles.

### n8n setup for dashboard search

1. Find the workspace ID under `GET /api/v1/workspaces`. Run `node n8n/prepare.mjs native WORKSPACE_UUID` for a local Windows install, or replace `native` with `docker` for Compose.
2. Import the generated **discovery.json** from the matching folder under `.local/n8n/`. Scheduled search, delivery, provider events and Sellbird have separate templates. Avoid duplicating published schedules.
3. Create two independent random tokens of at least 32 characters using a secret manager. For the inbound node set Header Auth to `X-Discovery-Key` with the first token. Set the corresponding server variable `N8N_DISCOVERY_KEYS` to an array shaped like `[{"workspace":"WORKSPACE_UUID","token":"FIRST_TOKEN"}]`. Use a 32-byte hex token.
4. On the HTTP node use `Authorization` with `Bearer SECOND_TOKEN`. In the API's `MACHINE_KEYS`, put only the SHA-256 digest of that raw token under scope `search` for the same workspace. An existing search credential for that workspace can be reused for this action. See [integration setup](integrations.md).
5. Publish in staging. The owner can now choose **n8n workflow**. The CRM sends only a run ID to `/webhook/ci360-discovery-WORKSPACE_UUID`. n8n calls `/automation/discover`. The CRM validates the workspace, checks the pending run, and queues it exactly once. A missing callback is a failure. No silent fallback occurs. Select **CRM worker** to run directly.
6. Keep campaigns disabled for the first test. Inspect **Run history** for source failures, duplicate counts and page totals. Investigate a stuck queue by checking the worker and database migrations. If the webhook fails, check publication, network addresses, both credentials, and that the same workspace ID was used throughout.

### Limits and launch checks

The application can only return information supported by a source. Source coverage, website permissions, available evidence and the AI budget determine how much research is possible. Each Google discovery call and each Claude page extraction consumes a request from the shared daily budget. Configure provider-level spending limits as well. Confirm a paid staging result before enabling a production rollout. No hosting or live website connection is required to try the demo.
