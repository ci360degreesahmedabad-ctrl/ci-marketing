import { GoogleAuth } from "google-auth-library";
import { z } from "zod";
import { check, Problem, type Row, type Scope } from "./db";
import type { IndexedCandidateRow, IndexedTransport } from "./google-leads";

const binding = z.object({
  workspace: z.uuid(),
  connectionId: z.uuid(),
  servingConfig: z
    .string()
    .regex(
      /^projects\/[a-z0-9-]+\/locations\/(global|eu|us)\/collections\/default_collection\/engines\/[a-zA-Z0-9_-]+\/servingConfigs\/[a-zA-Z0-9_-]+$/,
    ),
});
export function googleBinding(workspace: string, connectionId: string) {
  try {
    const bindings = z
      .array(binding)
      .parse(JSON.parse(process.env.GOOGLE_SEARCH_BINDINGS || "[]"));
    const matches = bindings.filter(
      (b) => b.workspace === workspace && b.connectionId === connectionId,
    );
    if (
      matches.length === 1 &&
      bindings.filter((b) => b.servingConfig === matches[0].servingConfig)
        .length === 1
    )
      return matches[0];
  } catch {
    /* Never include configuration in a response. */
  }
  return null;
}
export function activeLicense(source: Row) {
  const uses = String(source.permittedUses).split(",");
  return (
    source.status === "active" &&
    (!source.expiresAt || new Date(source.expiresAt).getTime() > Date.now()) &&
    ["index", "fetch", "ai_extract", "retain"].every((use) =>
      uses.includes(use),
    )
  );
}

const responseSchema = z.object({
  results: z
    .array(
      z.object({
        document: z.object({
          id: z.string().min(1).max(160),
          structData: z.object({
            revision: z.coerce.number().int().positive(),
          }),
        }),
      }),
    )
    .max(10)
    .default([]),
  nextPageToken: z.string().max(8192).optional(),
});

const google = new GoogleAuth({
  scopes: ["https://www.googleapis.com/auth/cloud-platform"],
});
async function accessToken() {
  const token = await google.getAccessToken().catch(() => null);
  check(
    token,
    "Google Cloud credentials unavailable. Check Application Default Credentials.",
    503,
  );
  return token;
}

// Each Google document ID is the local source_records.id UUID. Google is a
// ranking service only. A provider response can never set our crawl target.
export function cloudSearch(
  s: Scope,
  connectionId: string,
  token = accessToken,
  send = fetch,
): IndexedTransport["searchPage"] {
  return async (request) => {
    const config = googleBinding(s.w, connectionId);
    check(
      config,
      "Connect a dedicated Google Cloud search app to this source.",
      503,
    );
    const location = config.servingConfig.split("/")[3];
    const host =
      (location === "global" ? "" : location + "-") +
      "discoveryengine.googleapis.com";
    const bearer = await token();
    const response = await send(
      "https://" + host + "/v1/" + config.servingConfig + ":search",
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: {
          Authorization: "Bearer " + bearer,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(request),
      },
    ).catch(() => {
      throw new Problem(502, "Google Cloud search unreachable");
    });
    check(response.status !== 429, "Google Cloud search quota exceeded", 429);
    check(
      response.status !== 401 && response.status !== 403,
      "Google Cloud search access denied",
      403,
    );
    check(
      response.ok,
      "Google Cloud search failed. Check serving config and filter schema.",
      502,
    );
    const parsed = responseSchema.safeParse(
      await response.json().catch(() => null),
    );
    check(
      parsed.success,
      "Invalid Google Cloud search response. Return document IDs and revision.",
      502,
    );
    const rows: IndexedCandidateRow[] = [];
    for (const { document } of parsed.data.results) {
      const record = await s.first(
        "SELECT * FROM source_records WHERE w=? AND connectionId=? AND id=?",
        [connectionId, document.id],
      );
      if (!record || record.revision !== document.structData.revision) {
        rows.push({
          externalId: "stale-" + document.id.slice(0, 120),
          revision: document.structData.revision,
          company: "Missing or outdated index record",
          website: "",
          industry: "",
          city: "",
          country: "",
          licenseStatus: "stale",
        });
        continue;
      }
      rows.push(record as IndexedCandidateRow);
    }
    return { rows, nextPageToken: parsed.data.nextPageToken };
  };
}
