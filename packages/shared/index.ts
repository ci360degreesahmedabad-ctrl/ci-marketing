import { z } from "zod";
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
export const company = price.extend({
  ...task.shape,
  name,
  repId: z.uuid().or(z.literal("")).nullish(),
  domain: z
    .string()
    .trim()
    .max(253)
    .toLowerCase()
    .transform((v) => v.replace(/^https?:\/\/(www\.)?|^www\.|\/$/g, ""))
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
