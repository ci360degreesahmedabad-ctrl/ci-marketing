import { z } from "zod";
import {
  googleAdsLeadSchema,
  metaLeadSchema,
  linkedinLeadSchema,
} from "../../packages/shared/index";
import { type Row, check } from "./db";

const digits = z.string().regex(/^\d+$/);
const key = z.string().min(1);
const binding = { workspace: z.uuid(), form: digits };
const config = z.discriminatedUnion("connector", [
  z.object({
    ...binding,
    connector: z.literal("google_ads"),
    version: z.string().regex(/^v\d+$/),
    customer: digits,
    manager: digits.optional(),
    developerToken: key,
    clientId: key,
    clientSecret: key,
    refreshToken: key,
  }),
  z.object({
    ...binding,
    connector: z.literal("meta_lead_ads"),
    version: z.string().regex(/^v\d+\.\d+$/),
    pageToken: key,
  }),
  z.object({
    ...binding,
    connector: z.literal("linkedin_lead_sync"),
    version: z.string().regex(/^\d{6}$/),
    account: digits,
    formVersion: digits,
    accessToken: key,
    questions: z.record(
      digits,
      z.enum(["email", "phone", "full_name", "company_name"]),
    ),
  }),
]);
export type Provider = z.infer<typeof config>;
export function providerSettings(raw = process.env.AD_CONNECTIONS || "[]") {
  const list = z.array(config).max(100).parse(JSON.parse(raw));
  const forms = new Set<string>();
  const accounts = new Map<string, string>();
  for (const p of list) {
    const group = p.workspace + "/" + p.connector;
    const form = p.connector + "/" + p.form;
    check(!forms.has(form), "Duplicate or shared advertising form", 422);
    forms.add(form);
    const owner =
      p.connector === "google_ads"
        ? p.customer
        : p.connector === "linkedin_lead_sync"
          ? p.account
          : p.workspace;
    check(
      !accounts.has(group) || accounts.get(group) === owner,
      "Conflicting provider account",
      422,
    );
    accounts.set(group, owner);
  }
  return list;
}
const time = (d: number) => new Date(d).toISOString();
const googleTime = (d: number) =>
  time(d).slice(0, 19).replace("T", " ") + "+00:00";
const iso = (v: string | number) => new Date(v).toISOString();
export async function fetchLeads(
  p: Provider,
  from: number,
  to: number,
  send: typeof fetch = fetch,
) {
  const deadline = AbortSignal.timeout(30000);
  async function request(
    url: string,
    headers: Record<string, string>,
    body?: string,
  ): Promise<Row> {
    const res = await send(url, {
      method: body ? "POST" : "GET",
      headers,
      body,
      redirect: "error",
      signal: deadline,
    });
    if (!res.ok) {
      const info = (await res.json().catch(() => ({}))) as Row;
      const revoked =
        info.error === "invalid_grant" || info.error?.code === 190;
      throw Object.assign(new Error("Provider request failed"), {
        status: revoked ? 401 : res.status,
      });
    }
    const result = (await res.json()) as Row;
    check(result && !result.error, "Invalid provider response", 502);
    return result;
  }
  const items: Row[] = [];
  let after = "";
  let googleToken = "";
  if (p.connector === "google_ads") {
    const oauth = await request(
      "https://oauth2.googleapis.com/token",
      { "Content-Type": "application/x-www-form-urlencoded" },
      new URLSearchParams({
        client_id: p.clientId,
        client_secret: p.clientSecret,
        refresh_token: p.refreshToken,
        grant_type: "refresh_token",
      }).toString(),
    );
    googleToken = key.parse(oauth.access_token);
  }
  for (let page = 0; page < 20; page++) {
    if (p.connector === "google_ads") {
      const prefix = "lead_form_submission_data.";
      const query =
        "SELECT " +
        [
          "id",
          "asset",
          "campaign",
          "gclid",
          "submission_date_time",
          "lead_form_submission_fields",
        ]
          .map((f) => prefix + f)
          .join(", ") +
        " FROM lead_form_submission_data WHERE " +
        prefix +
        "asset = 'customers/" +
        p.customer +
        "/assets/" +
        p.form +
        "' AND " +
        prefix +
        "submission_date_time >= '" +
        googleTime(from) +
        "' AND " +
        prefix +
        "submission_date_time < '" +
        googleTime(to) +
        "'";
      const data = await request(
        "https://googleads.googleapis.com/" +
          p.version +
          "/customers/" +
          p.customer +
          "/googleAds:search",
        {
          "Content-Type": "application/json",
          Authorization: "Bearer " + googleToken,
          "developer-token": p.developerToken,
          ...(p.manager ? { "login-customer-id": p.manager } : {}),
        },
        JSON.stringify({ query, ...(after ? { pageToken: after } : {}) }),
      );
      check(
        Array.isArray(data.results) || typeof data.fieldMask === "string",
        "Invalid Google response",
        502,
      );
      for (const row of data.results ?? []) {
        const lead = row.leadFormSubmissionData;
        check(
          lead.asset === "customers/" + p.customer + "/assets/" + p.form,
          "Unexpected Google form",
          502,
        );
        items.push(
          googleAdsLeadSchema.parse({
            lead_id: lead.id,
            form_id: p.form,
            occurred_at: iso(lead.submissionDateTime.replace(" ", "T")),
            gcl_id: lead.gclid,
            campaign_id: lead.campaign?.split("/").pop(),
            user_column_data: lead.leadFormSubmissionFields.map((f: Row) => ({
              column_id: f.fieldType,
              string_value: f.fieldValue,
            })),
          }),
        );
      }
      after = data.nextPageToken || "";
    } else if (p.connector === "meta_lead_ads") {
      const url = new URL(
        "https://graph.facebook.com/" + p.version + "/" + p.form + "/leads",
      );
      url.search = new URLSearchParams({
        fields: "id,form_id,created_time,field_data,ad_id,campaign_id,platform",
        limit: "100",
        filtering: JSON.stringify([
          {
            field: "time_created",
            operator: "GREATER_THAN",
            value: Math.floor(from / 1000) - 1,
          },
          {
            field: "time_created",
            operator: "LESS_THAN",
            value: Math.ceil(to / 1000),
          },
        ]),
        ...(after ? { after } : {}),
      }).toString();
      const data = await request(url.href, {
        Authorization: "Bearer " + p.pageToken,
      });
      for (const lead of data.data) {
        check(lead.form_id === p.form, "Unexpected Meta form", 502);
        items.push(
          metaLeadSchema.parse({
            ...lead,
            marketing_opt_in: false,
            leadgen_id: lead.id,
            created_time: iso(lead.created_time),
            platform: ["ig", "instagram"].includes(lead.platform)
              ? "instagram"
              : "facebook",
          }),
        );
      }
      // Never forward credentials to a paging URL from the response.
      after = data.paging?.next ? key.parse(data.paging.cursors?.after) : "";
    } else {
      const urn =
        "urn:li:versionedLeadGenForm:(urn:li:leadGenForm:" +
        p.form +
        "," +
        p.formVersion +
        ")";
      const query =
        "q=owner&owner=(sponsoredAccount:" +
        encodeURIComponent("urn:li:sponsoredAccount:" + p.account) +
        ")&leadType=(leadType:SPONSORED)&limitedToTestLeads=false&versionedLeadGenFormUrn=" +
        encodeURIComponent(urn).replaceAll("(", "%28").replaceAll(")", "%29") +
        "&submittedAtTimeRange=(start:" +
        from +
        ",end:" +
        to +
        ")&start=" +
        (after || 0) +
        "&count=100";
      const data = await request(
        "https://api.linkedin.com/rest/leadFormResponses?" + query,
        {
          Authorization: "Bearer " + p.accessToken,
          "LinkedIn-Version": p.version,
          "X-Restli-Protocol-Version": "2.0.0",
        },
      );
      for (const lead of data.elements) {
        check(
          lead.versionedLeadGenFormUrn === urn,
          "Unexpected LinkedIn form",
          502,
        );
        const answers = lead.formResponse.answers.flatMap((a: Row) => {
          const q = p.questions[a.questionId],
            value = a.answerDetails?.textQuestionAnswer?.answer;
          return q && value ? [{ questionId: q, answerValue: value }] : [];
        });
        items.push(
          linkedinLeadSchema.parse({
            leadId: lead.id,
            formId: p.form,
            submittedAt: iso(lead.submittedAt),
            answers,
          }),
        );
      }
      const offset = Number(after) + data.elements.length;
      after =
        data.paging?.links?.some((link: Row) => link.rel === "next") ||
        offset < data.paging?.total ||
        (!data.paging?.total && data.elements.length >= 100)
          ? String(offset)
          : "";
    }
    check(items.length <= 2000, "Too many leads in one sync window", 503);
    if (!after) return items;
  }
  throw Error("Page limit exceeded");
}
