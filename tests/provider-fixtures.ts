import assert from "node:assert/strict";
import { extractIndexed, sendClaude } from "../apps/api/ai";
import { scope } from "../apps/api/db";
import { cloudSearch } from "../apps/api/google-search";
import {
  DEMO_FIXTURE_PAGES,
  ensureDemoDataSource,
  extractFromFixturePage,
  type IndexedTransport,
} from "../apps/api/google-leads";

// Exercise the real codecs, authorization checks, pagination and worker. Only
// provider network I/O, ADC and the paid-call reservation are replaced.
export async function providerFixtures(workspace: string) {
  const s = scope(workspace);
  const connection = await ensureDemoDataSource(s);
  assert.ok(connection);
  const records = await s.list(
    "SELECT id,revision FROM source_records WHERE w=? AND connectionId=? ORDER BY externalId",
    [connection.id],
  );
  assert.equal(records.length, 2);
  const servingConfig =
    "projects/ci360-test/locations/global/collections/default_collection/engines/packaging/servingConfigs/default_search";
  process.env.GOOGLE_SEARCH_BINDINGS = JSON.stringify([
    { workspace, connectionId: connection.id, servingConfig },
  ]);
  process.env.CLAUDE_MODEL = "fixture-model";
  process.env.CLAUDE_KEY = "fixture-credential";
  const calls = { search: 0, page: 0, claude: 0 };
  const transport: IndexedTransport = {
    searchPage: cloudSearch(
      s,
      connection.id,
      async () => "fixture-token",
      async (url, init) => {
        assert.equal(
          url,
          "https://discoveryengine.googleapis.com/v1/" +
            servingConfig +
            ":search",
        );
        assert.equal(
          new Headers(init?.headers).get("authorization"),
          "Bearer fixture-token",
        );
        const body = JSON.parse(String(init?.body));
        assert.match(body.query, /packaging/i);
        assert.equal(body.pageSize, 10);
        const idx = body.pageToken === "next" ? 1 : 0;
        const { id, revision } = records[idx];
        calls.search++;
        return Response.json({
          results: [
            {
              document: {
                id,
                structData: {
                  revision,
                  website: "https://unapproved.example/",
                },
              },
            },
          ],
          ...(!idx ? { nextPageToken: "next" } : {}),
        });
      },
    ),
    async fetchPage(url) {
      assert.ok(DEMO_FIXTURE_PAGES[url]);
      calls.page++;
      return DEMO_FIXTURE_PAGES[url];
    },
    async extractLead(w, url, text, brief) {
      return extractIndexed(w, url, text, brief, async (_, instruction, data) =>
        sendClaude(instruction, data, async (endpoint, init) => {
          assert.equal(endpoint, "https://api.anthropic.com/v1/messages");
          const body = JSON.parse(String(init?.body));
          assert.equal(body.model, "fixture-model");
          assert.equal(
            new Headers(init?.headers).get("x-api-key"),
            "fixture-credential",
          );
          assert.ok(!body.system.includes(brief));
          assert.ok(JSON.parse(body.messages[0].content).text.includes(text));
          const lead = extractFromFixturePage(url, text);
          calls.claude++;
          return Response.json({
            stop_reason: "end_turn",
            content: [{ type: "text", text: JSON.stringify(lead) }],
          });
        }),
      );
    },
  };
  return { transport, calls, connection, records };
}
