import { z } from "zod";
export const defaultProductName = "CI360Degrees Marketing Automation";
export const stages = [
  "Suspect",
  "Prospect",
  "Approach",
  "Negotiation",
  "Closure",
  "Order",
] as const;
export const actions = [
  "Call",
  "Meeting",
  "Outreach",
  "Quotation",
  "Agreement",
  "Signature",
  "Decline",
  "Reopen",
  "Follow-up",
] as const;
export const safeUrl = z
  .url({ protocol: /^https$/ })
  .max(500)
  .refine(
    // Refinements also run on text that is not a URL, such as a blank field.
    (v) => !URL.canParse(v) || (!new URL(v).username && !new URL(v).password),
    "Use a public HTTPS URL",
  );
export const optionalUrl = safeUrl.or(z.literal("")).nullish();
export const name = z.string().trim().min(1).max(130);
export const zone = z
  .string()
  .max(80)
  .refine((v) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: v });
      return true;
    } catch {
      return false;
    }
  }, "Invalid time zone");
export const price = z.object({
  amount: z.coerce.string().regex(/^\d{1,14}(\.\d{1,2})?$/),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/),
});
export const task = z.object({
  title: z.string().max(180).default(""),
  due: z.iso.date().or(z.literal("")).nullish(),
});
export const companyTypes = [
  "B2B",
  "B2C",
  "D2C",
  "Enterprise",
  "SMB",
  "Agency",
  "Other",
] as const;

export const company = price.extend({
  ...task.shape,
  name,
  companyType: z.enum(companyTypes).default("B2B"),
  sector: z.string().trim().max(130).default(""),
  city: z.string().trim().max(100).default(""),
  decisionMaker: z.string().trim().max(130).default(""),
  decisionMakerRole: z.string().trim().max(100).default(""),
  publishedEmail: z.email().max(254).or(z.literal("")).default(""),
  publishedPhone: z.string().trim().max(50).default(""),
  turnover: z.string().trim().max(120).default(""),
  funding: z.string().trim().max(120).default(""),
  serviceToOffer: z.string().trim().max(160).default(""),
  monthlyFee: z
    .union([z.literal(""), z.null(), z.undefined(), z.coerce.number().min(0).max(999999999999)])
    .transform((v) => (v === "" || v === null || v === undefined ? null : v))
    .default(null),
  contractMonths: z
    .union([z.literal(""), z.null(), z.undefined(), z.coerce.number().int().min(0).max(120)])
    .transform((v) => (v === "" || v === null || v === undefined ? null : v))
    .default(null),
  firstContactOn: z.iso.date().or(z.literal("")).nullish().default(null),
  repId: z.uuid().or(z.literal("")).nullish(),
  domain: z
    .string()
    .trim()
    .max(253)
    .toLowerCase()
    .transform((v) => v.replace(/^https?:\/\/(www\.)?|^www\.|\/.*$/g, ""))
    .pipe(
      z
        .string()
        .regex(/^([a-z0-9-]+\.)+[a-z]{2,}$/)
        .or(z.literal("")),
    )
    .default(""),
  stage: z.enum(stages),
  notes: z.string().max(5000).default(""),
  presentation: optionalUrl,
});
export const contact = z.object({
  name,
  role: name.max(90),
  designation: z.string().max(130).nullish(),
  email: z.email().max(254).or(z.literal("")).nullish(),
  phone: z.string().max(50).nullish(),
  linkedin: z
    .url({ hostname: /^(www\.)?linkedin\.com$/, protocol: /^https$/ })
    .max(500)
    .refine(
      (s) => !URL.canParse(s) || new URL(s).pathname.startsWith("/in/"),
      "Use a personal LinkedIn profile URL",
    )
    .or(z.literal(""))
    .nullish(),
});
export const article = z.object({
  title: name,
  category: name.max(80),
  posted: z.iso.date(),
  url: optionalUrl,
  body: z.string().min(1).max(5000),
});
export const rule = z.object({
  brief: z.string().trim().min(5).max(4000),
  zone,
  startAt: z.iso.time({ precision: -1 }),
  enabled: z.boolean(),
  autoAdd: z.boolean().default(false),
  threshold: z.coerce.number().int().min(0).max(100).default(85),
  sources: z.array(safeUrl).min(1).max(6),
});
export const message = z.object({
  subject: z.string().max(200).default(""),
  body: z
    .string()
    .trim()
    .min(2)
    .max(3000)
    .refine(
      (s) => /opt out|unsubscribe|stop|no thanks/i.test(s),
      "Include an opt-out",
    ),
});
export const sequence = z.array(message).length(3);
export const day = (zone: string, at = new Date()) =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
export const clock = (zone: string, at = new Date()) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
export type Deal = z.infer<typeof company> & {
  id: string;
  version: number;
  status: string;
  created: string;
  lastAt: string | null;
  owner?: string;
};
export function health(c: Deal, tz: string, at = new Date()) {
  const active = c.status === "active" && c.stage !== "Order";
  const cold = active && +at - Date.parse(c.lastAt || c.created) >= 604800000;
  const due = active && !!c.due && c.due <= day(tz, at);
  return { active, cold, due, queue: due || cold, won: c.status === "won" };
}
export const qualify = (auto: boolean, score: number, min = 85) =>
  auto && score >= min;
export const next = (sent: number, at = new Date()) =>
  sent >= 3 ? null : new Date(+at + (sent === 1 ? 3 : 4) * 86400000);
export const enquiryPurposes = [
  "respond_to_quote",
  "consultation",
  "demo_request",
  "support",
  "general_enquiry",
] as const;
export const formIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(
    /^[a-zA-Z0-9._-]+$/,
    "Use letters, numbers, dots, hyphens or underscores",
  );
export const intakeBinding = z.object({
  formId: formIdSchema,
  label: name,
  defaultRepId: z.uuid().or(z.literal("")).nullish(),
});
export const firstPartyEnquiry = z.object({
  eventId: z.string().trim().min(1).max(160),
  formId: formIdSchema,
  occurredAt: z.iso.datetime(),
  contact: z
    .object({
      email: z
        .email()
        .max(254)
        .transform((v) => v.trim().toLowerCase())
        .or(z.literal(""))
        .optional(),
      name: z.string().trim().max(130).optional(),
      phone: z.string().trim().max(50).optional(),
      company: z.string().trim().max(130).optional(),
      website: optionalUrl,
    })
    .refine(
      (c) => Boolean(c.email || c.phone),
      "Provide a contact email or phone",
    ),
  service: z.string().trim().min(1).max(100),
  purpose: z.enum(enquiryPurposes),
  marketingOptIn: z.boolean().default(false),
});
export type FirstPartyEnquiry = z.infer<typeof firstPartyEnquiry>;
export const routingRuleSchema = z
  .object({
    zone,
    workStart: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM"),
    workEnd: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM"),
    workDays: z
      .string()
      .trim()
      .regex(/^[1-7](,[1-7])*$/, "Use comma-separated weekdays 1-7"),
    slaMinutes: z.coerce.number().int().min(5).max(10080),
    repCapacity: z.coerce.number().int().min(1).max(500),
    fallbackQueueName: name.max(100).default("Unassigned Fallback Queue"),
  })
  .refine((r) => r.workEnd > r.workStart, "workEnd must be after workStart");
export type RoutingRule = z.infer<typeof routingRuleSchema>;

function parseHHMM(hhmm: string) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}
function localParts(at: Date, tz: string) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "";
  const map: Record<string, number> = {
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
    Sun: 7,
  };
  return {
    weekday: map[get("weekday")] || 1,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}
export function computeBusinessDeadline(
  from: Date,
  slaMinutes: number,
  rule: Pick<RoutingRule, "zone" | "workStart" | "workEnd" | "workDays">,
): Date {
  const startMin = parseHHMM(rule.workStart);
  const endMin = parseHHMM(rule.workEnd);
  const days = new Set(rule.workDays.split(",").map(Number));
  let cur = new Date(Math.ceil(+from / 60000) * 60000);
  let remaining = Math.max(1, Math.floor(slaMinutes));
  for (let guard = 0; guard < 1000 && remaining > 0; guard++) {
    const lp = localParts(cur, rule.zone);
    if (!days.has(lp.weekday) || lp.minutes >= endMin) {
      // Jump to next day's approximate midnight + 1 min or step forward by hours until next day
      const minsLeftToday = 1440 - lp.minutes;
      cur = new Date(+cur + minsLeftToday * 60000);
      continue;
    }
    if (lp.minutes < startMin) {
      cur = new Date(+cur + (startMin - lp.minutes) * 60000);
      continue;
    }
    const available = endMin - lp.minutes;
    const take = Math.min(remaining, available);
    cur = new Date(+cur + take * 60000);
    remaining -= take;
  }
  return cur;
}
export const adapterConnectors = [
  "google_ads",
  "meta_lead_ads",
  "tagged_website",
  "linkedin_lead_sync",
  "qr_event",
] as const;
export type AdapterConnector = (typeof adapterConnectors)[number];
export const connectorCreateSchema = z.object({
  connector: z.enum(adapterConnectors),
  label: name,
});
export const connectorFormMapSchema = z.object({
  connector: z.enum(adapterConnectors),
  externalFormId: formIdSchema.max(120),
  service: z.string().trim().min(1).max(100),
  purpose: z.enum(enquiryPurposes).default("respond_to_quote"),
  defaultRepId: z.uuid().or(z.literal("")).nullish(),
});
export const googleAdsLeadSchema = z.object({
  lead_id: z.string().trim().min(1).max(160),
  form_id: formIdSchema.max(120),
  occurred_at: z.iso.datetime().optional(),
  is_test: z.boolean().optional(),
  gcl_id: z.string().trim().max(120).optional(),
  campaign_id: z.string().trim().max(120).optional(),
  marketing_opt_in: z.boolean().default(false),
  user_column_data: z
    .array(
      z.object({
        column_id: z.string().trim().min(1).max(80),
        string_value: z.string().trim().max(254),
      }),
    )
    .min(1)
    .max(30),
});
export const metaLeadSchema = z.object({
  leadgen_id: z.string().trim().min(1).max(160),
  form_id: formIdSchema.max(120),
  platform: z.enum(["facebook", "instagram"]).default("facebook"),
  created_time: z.union([z.iso.datetime(), z.number().int().positive()]),
  campaign_id: z.string().trim().max(120).optional(),
  ad_id: z.string().trim().max(120).optional(),
  marketing_opt_in: z.boolean().default(false),
  field_data: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(80),
        values: z.array(z.string().trim().max(254)).min(1).max(5),
      }),
    )
    .min(1)
    .max(30),
});
export const taggedWebsiteEnquirySchema = firstPartyEnquiry.extend({
  utmSource: z.string().trim().min(1).max(80),
  utmMedium: z.string().trim().max(80).optional(),
  utmCampaign: z.string().trim().max(120).optional(),
  sourceTag: z.string().trim().max(120).optional(),
});
export const appointmentSchema = z.object({
  bookingId: z.string().trim().min(1).max(120),
  contactId: z.uuid(),
  title: name.max(180),
  scheduledAt: z.iso.datetime(),
  zone: zone.default("UTC"),
});
export const rescheduleSchema = z.object({
  scheduledAt: z.iso.datetime(),
  zone: zone.optional(),
  version: z.coerce.number().int().min(1),
});
export const serviceLines = [
  "design",
  "web",
  "advertising",
  "seo",
  "social",
  "video",
  "print",
  "retention",
] as const;
export type ServiceLine = (typeof serviceLines)[number];
export const quoteSchema = z.object({
  companyId: z.uuid(),
  quoteNumber: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[a-zA-Z0-9._-]+$/),
  serviceLine: z.enum(serviceLines),
  subtotal: z.coerce.number().positive().max(999999999999),
  discountPct: z.coerce.number().min(0).max(50).default(0),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/)
    .default("INR"),
  scopeSummary: z.string().trim().min(5).max(3000),
});
export const quoteAcceptSchema = z.object({
  eventId: z.string().trim().min(1).max(160),
  acceptedBy: name,
  method: z.enum(["esign", "email_confirmation", "po"]).default("esign"),
  acceptedAt: z.iso.datetime(),
});
const briefTemplates: Record<
  ServiceLine,
  { deliverables: string[]; approvalGates: string[] }
> = {
  design: {
    deliverables: [
      "Brand moodboard",
      "Design system kit",
      "Final print/digital assets",
    ],
    approvalGates: ["Concept sign-off", "Final asset publication approval"],
  },
  web: {
    deliverables: [
      "Information architecture",
      "Responsive UI build",
      "QA & staging deployment",
    ],
    approvalGates: ["Staging sign-off", "Production launch approval"],
  },
  advertising: {
    deliverables: [
      "Channel media plan",
      "Ad creative set",
      "Conversion tracking setup",
    ],
    approvalGates: ["Creative approval", "Ad spend budget approval"],
  },
  seo: {
    deliverables: [
      "Technical audit",
      "Keyword & content plan",
      "On-page optimization",
    ],
    approvalGates: ["Content publication approval"],
  },
  social: {
    deliverables: [
      "Content calendar",
      "Creative posts & reels",
      "Community moderation guide",
    ],
    approvalGates: ["Calendar & post publication approval"],
  },
  video: {
    deliverables: [
      "Script & storyboard",
      "Production cut",
      "Final graded exports",
    ],
    approvalGates: ["Script approval", "Final cut publication approval"],
  },
  print: {
    deliverables: [
      "Print-ready layouts",
      "CMYK preflight proofs",
      "Vendor spec sheet",
    ],
    approvalGates: ["Print proof & spend approval"],
  },
  retention: {
    deliverables: [
      "Lifecycle journey map",
      "Approved email/WhatsApp templates",
      "KPI review cadence",
    ],
    approvalGates: ["Template & audience permission approval"],
  },
};
export function buildScopedBrief(
  serviceLine: ServiceLine,
  companyName: string,
  scopeSummary: string,
) {
  const tpl = briefTemplates[serviceLine];
  return {
    serviceLine,
    client: companyName,
    scopeSummary,
    deliverables: tpl.deliverables,
    approvalGates: tpl.approvalGates,
  };
}
export const attributionRules = ["first_touch", "last_touch"] as const;
export const reportSnapshotSchema = z.object({
  periodStart: z.iso.date(),
  periodEnd: z.iso.date(),
  attributionRule: z.enum(attributionRules).default("first_touch"),
});
export const paymentReceiptSchema = z.object({
  receiptKey: z.string().trim().min(1).max(160),
  amount: z
    .union([z.string(), z.number()])
    .transform(String)
    .pipe(
      z
        .string()
        .regex(/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/)
        .refine(
          (v) => Number(v) > 0,
          "Use a positive amount in major currency units",
        ),
    ),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/)
    .default("INR"),
  receivedAt: z.iso.datetime(),
});
export const linkedinLeadSchema = z.object({
  leadId: z.string().trim().min(1).max(160),
  formId: formIdSchema.max(120),
  submittedAt: z.iso.datetime(),
  campaignId: z.string().trim().max(120).optional(),
  marketingOptIn: z.boolean().default(false),
  answers: z
    .array(
      z.object({
        questionId: z.string().trim().min(1).max(80),
        answerValue: z.string().trim().max(254),
      }),
    )
    .min(1)
    .max(30),
});
export const qrEventLeadSchema = z.object({
  eventId: z.string().trim().min(1).max(160),
  qrCampaignId: formIdSchema.max(120),
  scannedAt: z.iso.datetime(),
  venue: z.string().trim().max(120).optional(),
  contact: firstPartyEnquiry.shape.contact,
  purpose: z.enum(enquiryPurposes).default("respond_to_quote"),
  marketingOptIn: z.boolean().default(false),
});
export const approvedImportSchema = z.object({
  sourceName: name.max(100),
  permissionBasis: z.string().trim().min(5).max(200),
  rows: z
    .array(
      z.object({
        eventId: z.string().trim().min(1).max(160),
        occurredAt: z.iso.datetime(),
        contact: firstPartyEnquiry.shape.contact,
        service: z.string().trim().min(1).max(100),
        purpose: z.enum(enquiryPurposes).default("respond_to_quote"),
        marketingOptIn: z.boolean().default(false),
        utmSource: z.string().trim().max(80).optional(),
      }),
    )
    .min(1)
    .max(100),
});
export const channelCatalog = [
  {
    id: "linkedin_lead_sync",
    name: "LinkedIn Lead Sync",
    availability: "fixture_verified",
    endpoint: "POST /intake/linkedin-leads",
    requiredPermission:
      "LinkedIn Marketing Developer Platform Lead Sync (r_marketing_leadgen_automation) + client org authorization",
    revocationBehavior:
      "Revoked token pauses only linkedin_lead_sync (paused_auth -> 503); other connectors unaffected",
    manualFallback: "POST /api/v1/enquiries/import (approved batch import)",
  },
  {
    id: "qr_event",
    name: "QR Event Capture",
    availability: "fixture_verified",
    endpoint: "POST /intake/qr-event",
    requiredPermission:
      "Explicit attendee opt-in notice at QR booth/event + workspace form mapping",
    revocationBehavior:
      "Revoked token pauses only qr_event (paused_auth -> 503); other connectors unaffected",
    manualFallback: "POST /api/v1/enquiries/import (approved batch import)",
  },
  {
    id: "approved_import",
    name: "Approved Manual / Batch Import",
    availability: "fixture_verified",
    endpoint: "POST /api/v1/enquiries/import",
    requiredPermission:
      "Workspace owner/editor documented permissionBasis + suppression enforcement",
    revocationBehavior: "Role revocation immediately blocks import access",
    manualFallback: "Direct manual entry in CRM",
  },
  {
    id: "organic_social_inbox",
    name: "Organic Social Inboxes",
    availability: "unavailable",
    endpoint: null,
    requiredPermission:
      "Platform-specific inbox webhook approval (Meta/LinkedIn/X) — not enabled",
    revocationBehavior: "N/A until enabled",
    manualFallback: "POST /api/v1/enquiries/import (approved batch import)",
  },
  {
    id: "youtube_referrals",
    name: "YouTube Referrals",
    availability: "unavailable",
    endpoint: null,
    requiredPermission:
      "Use tagged website UTM landing pages (POST /intake/website-tagged) — direct API unavailable",
    revocationBehavior: "N/A until enabled",
    manualFallback:
      "POST /intake/website-tagged or POST /api/v1/enquiries/import",
  },
  {
    id: "opt_in_chat",
    name: "Opt-in Website Chat",
    availability: "unavailable",
    endpoint: null,
    requiredPermission:
      "Authorized chat vendor webhook with explicit consent capture — not enabled",
    revocationBehavior: "N/A until enabled",
    manualFallback: "POST /intake/forms or POST /api/v1/enquiries/import",
  },
  {
    id: "regional_ad_platforms",
    name: "Permitted Regional Ad Platforms",
    availability: "unavailable",
    endpoint: null,
    requiredPermission:
      "Client-authorized regional ad API agreement — not enabled",
    revocationBehavior: "N/A until enabled",
    manualFallback: "POST /api/v1/enquiries/import (approved batch import)",
  },
  {
    id: "business_portals",
    name: "Licensed Business Portals",
    availability: "unavailable",
    endpoint: null,
    requiredPermission:
      "Licensed B2B portal feed contract — not enabled (no scraping permitted)",
    revocationBehavior: "N/A until enabled",
    manualFallback: "POST /api/v1/enquiries/import (approved batch import)",
  },
] as const;

export const salesSkillCategories = [
  "email_framework",
  "signal_playbook",
  "objection_handling",
  "lead_qualification",
  "offer_strategy",
  "sales_methodology",
  "linkedin_outreach",
] as const;

export const salesSkillSlug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9_-]{1,79}$/, "Use lowercase letters, digits, - or _");

export const salesSkillCreateSchema = z.object({
  slug: salesSkillSlug,
  title: name.max(140),
  category: z.enum(salesSkillCategories).default("sales_methodology"),
  agentScope: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[a-z,]+$/, "Use comma-separated scopes such as writer,handler")
    .default("writer,handler"),
  body: z.string().trim().min(10).max(20000),
  active: z.boolean().default(true),
});

export const salesSkillUpdateSchema = z.object({
  title: name.max(140).optional(),
  category: z.enum(salesSkillCategories).optional(),
  agentScope: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[a-z,]+$/, "Use comma-separated scopes such as writer,handler")
    .optional(),
  body: z.string().trim().min(10).max(20000).optional(),
  active: z.boolean().optional(),
  version: z.number().int().positive(),
});

export const sellbirdEventTypes = [
  "lead.created",
  "reply.received",
  "meeting.booked",
  "stage.changed",
  "test.ping",
] as const;

export const sellbirdPersonSchema = z.object({
  id: z.string().trim().max(120).optional(),
  email: z.string().trim().max(254).optional().default(""),
  name: z.string().trim().max(140).optional().default(""),
  company: z.string().trim().max(160).optional().default(""),
  stage: z.string().trim().max(60).optional().default(""),
  source: z.string().trim().max(60).optional().default("sellbird"),
});

export const sellbirdEventSchema = z.object({
  id: z.string().trim().min(1).max(160),
  type: z.enum(sellbirdEventTypes),
  created_at: z.string().trim().min(1).max(60).optional(),
  api_version: z.string().trim().max(40).optional(),
  data: z
    .object({
      person: sellbirdPersonSchema.optional(),
      found_via: z.string().trim().max(160).optional(),
      intent: z.string().trim().max(80).optional(),
      text: z.string().trim().max(2000).optional(),
      conversation_id: z.string().trim().max(120).optional(),
      needs_you: z.boolean().optional(),
      meeting: z
        .object({
          starts_at: z.string().trim().max(60).nullable().optional(),
          title: z.string().trim().max(160).optional(),
        })
        .optional(),
      emails_cancelled: z.number().int().nonnegative().optional(),
      from: z.string().trim().max(60).optional(),
      to: z.string().trim().max(60).optional(),
      by: z.string().trim().max(80).optional(),
      reason: z.string().trim().max(300).optional(),
      message: z.string().trim().max(300).optional(),
    })
    .default({}),
});

export const sellbirdSimulateSchema = z.object({
  type: z.enum(sellbirdEventTypes).default("lead.created"),
  personName: z.string().trim().max(140).optional(),
  personEmail: z.string().trim().max(254).optional(),
  companyName: z.string().trim().max(160).optional(),
  note: z.string().trim().max(300).optional(),
});

export const teamFollowupChannels = [
  "call",
  "whatsapp",
  "email",
  "meeting",
  "note",
] as const;

export const teamFollowupSchema = z.object({
  channel: z.enum(teamFollowupChannels).default("call"),
  outcome: z.string().trim().min(2).max(500),
  nextFollowUp: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
    .optional()
    .or(z.literal("")),
  markReviewed: z.boolean().default(true),
});

export const dataSourceKinds = [
  "google_cloud_index",
  "csv_directory",
  "licensed_feed",
] as const;

export const dataSourceCreateSchema = z.object({
  name: name.max(140),
  supplier: name.max(140),
  sourceKind: z.enum(dataSourceKinds).default("google_cloud_index"),
  licenseRef: z.string().trim().min(2).max(180),
  permittedUses: z
    .array(z.enum(["index", "fetch", "ai_extract", "retain", "contact"]))
    .min(1)
    .default(["index", "fetch", "ai_extract", "retain"]),
  allowedHosts: z.array(z.hostname().toLowerCase()).max(100).default([]),
  expiresAt: z.iso.datetime().optional(),
  coverage: z
    .object({
      cities: z.array(z.string().trim().max(80)).max(50).default([]),
      industries: z.array(z.string().trim().max(100)).max(50).default([]),
    })
    .optional(),
});

export const sourceRecordRowSchema = z.object({
  external_id: z.string().trim().min(1).max(160),
  company: name.max(180),
  industry: z.string().trim().min(1).max(140),
  city: z.string().trim().min(1).max(100),
  country: z.string().trim().min(2).max(10).toUpperCase(),
  website: safeUrl.refine(v=>v.length<=255),
  updated_at: z.iso.datetime({offset:true}),
});

export const sourceBatchSchema = z.object({
  connectionId: z.uuid(),
  sessionId: z.string().trim().min(1).max(120),
  batchId: z.string().trim().min(1).max(160),
  cursor: z.string().trim().max(500).optional(),
  rows: z.array(sourceRecordRowSchema).max(50),
});

export const discoveryFiltersSchema = z.object({
  industry: z.string().trim().max(140).optional(),
  city: z.string().trim().max(100).optional(),
  country: z.string().trim().max(10).toUpperCase().optional(),
  services: z.array(z.string().trim().max(100)).max(10).default([]),
  requireExplicitIntent: z.boolean().default(false),
});

export const discoverySourceSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("google_cloud_index"),
    connectionId: z.uuid(),
  }),
  z.object({
    kind: z.literal("direct_urls"),
    urls: z.array(safeUrl).min(1).max(6),
  }),
]);

export const googleAdsBindingCreateSchema = z.object({
  label: name.max(140),
  formId: z.string().trim().min(1).max(120),
  service: z.string().trim().min(1).max(100).default("website"),
  purpose: z.enum(enquiryPurposes).default("respond_to_quote"),
  repId: z.uuid().optional(),
  isTestOnly: z.boolean().default(true),
});

export const googleAdsNativeWebhookSchema = z.object({
  api_version: z.string().trim().max(20).optional(),
  lead_id: z.string().trim().min(1).max(160),
  google_key: z.string().trim().min(1).max(256),
  form_id: z.union([z.string(), z.number()]).transform((v) => String(v)),
  campaign_id: z
    .union([z.string(), z.number()])
    .transform((v) => String(v))
    .optional(),
  gcl_id: z.string().trim().max(180).optional(),
  is_test: z.boolean().default(false),
  user_column_data: z
    .array(
      z.object({
        column_id: z.string().trim().min(1).max(80),
        string_value: z.string().trim().max(500).optional().default(""),
      }),
    )
    .max(50)
    .default([]),
});

export type ScoreBreakdown = {
  sectorMatch: number;
  locationMatch: number;
  identityMatch: number;
  contactEvidence: number;
  explicitIntent: number;
  total: number;
  band: "high_fit" | "needs_review" | "low_fit";
};

export function scoreCandidateEvidence(input: {
  sectorMatches: boolean;
  locationMatches: boolean;
  identityAgreed: boolean;
  hasPublishedContact: boolean;
  hasExplicitIntent: boolean;
}): ScoreBreakdown {
  const sectorMatch = input.sectorMatches ? 30 : 0;
  const locationMatch = input.locationMatches ? 20 : 0;
  const identityMatch = input.identityAgreed ? 20 : 0;
  const contactEvidence = input.hasPublishedContact ? 10 : 0;
  const explicitIntent = input.hasExplicitIntent ? 20 : 0;
  const total =
    sectorMatch +
    locationMatch +
    identityMatch +
    contactEvidence +
    explicitIntent;
  const band =
    total >= 75 ? "high_fit" : total >= 50 ? "needs_review" : "low_fit";
  return {
    sectorMatch,
    locationMatch,
    identityMatch,
    contactEvidence,
    explicitIntent,
    total,
    band,
  };
}
