import express, { type ErrorRequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import { resolve } from "node:path";
import { ZodError } from "zod";
import { Problem, one, check } from "./db";
import { auth, account, identify } from "./auth";
import { crm } from "./crm";
import { adaptersMachine } from "./adapters";
import { googleLeadsMachine } from "./google-leads";
import { intakeMachine } from "./intake";
import { machine } from "./outreach";
import { sellbirdMachine } from "./sellbird";
import { discoveryMachine, research } from "./research";
export const app = express();
// Number of trusted reverse proxies, so rate limits see the visitor's address.
const hops = Number(process.env.TRUST_PROXY || 0);
if (!Number.isInteger(hops) || hops < 0 || hops > 5)
  throw Error("TRUST_PROXY must be a number of proxies from 0 to 5");
app.set("trust proxy", hops);
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        upgradeInsecureRequests:
          process.env.NODE_ENV === "production" ? [] : null,
      },
    },
    strictTransportSecurity:
      process.env.NODE_ENV === "production" ? undefined : false,
  }),
);
// Log which forwarded addresses repeat, as letters, so TRUST_PROXY can be set
// without recording anyone's address.
const chains = new Set<string>();
app.use((req, res, next) => {
  res.set("X-Robots-Tag", "noindex, nofollow");
  const list = (req.get("x-forwarded-for") || "").split(",").slice(-9);
  const names = [...new Set(list.map((x) => x.trim()))];
  const chain = list.map((x) => "ABCDEFGHI"[names.indexOf(x.trim())]).join(" ");
  if (chains.size < 4 && !chains.has(chain)) {
    chains.add(chain);
    console.log(
      list[0]
        ? `Forwarded addresses: ${chain}. TRUST_PROXY: ${hops}.`
        : `No forwarded addresses. TRUST_PROXY: ${hops}.`,
    );
  }
  next();
});
app.get("/health", async (_req, res) => {
  await one("SELECT 1");
  res.json({ ok: true });
});
app.post(
  ["/api/v1/data-sources/:id/import-csv", "/automation/source-batches"],
  express.json({ limit: "600kb" }),
);
app.use(
  express.json({
    limit: "48kb",
    verify: (req, _res, buf) => {
      (req as unknown as { rawBody?: Buffer }).rawBody = buf;
    },
  }),
);
app.use(
  rateLimit({
    limit: 600,
    windowMs: 60000,
    message: { error: "Too many requests" },
  }),
);
app.use(machine);
app.use(discoveryMachine);
app.use(intakeMachine);
app.use(adaptersMachine);
app.use(sellbirdMachine);
app.use(googleLeadsMachine);
app.use("/api/v1", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (req.method !== "GET")
    check(
      req.get("x-astra") === "1" && req.get("sec-fetch-site") !== "cross-site",
      "Same origin required",
      403,
    );
  next();
});
app.use("/api/v1/auth", auth);
app.use("/api/v1", identify, account, research, crm);
app.use("/api", (_req, res) =>
  res.status(404).json({ error: "Unknown route" }),
);
app.use(express.static("dist"));
app.get("/{*path}", (_req, res) =>
  res.sendFile("index.html", { root: resolve("dist") }),
);
const errors: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof ZodError) {
    res.status(422).json({
      error: err.issues
        .map((i) => i.path.join(".") + " " + i.message)
        .join(", "),
    });
    return;
  }
  if (err instanceof Problem) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err.code === "ER_DUP_ENTRY" || err.errno === 1451) {
    res.status(409).json({ error: "Duplicate entry or record in use" });
    return;
  }
  if (err.errno === 1452) {
    res.status(404).json({ error: "Related record not found" });
    return;
  }
  if (err.status === 400 || err.status === 413) {
    res.status(err.status).json({ error: "Invalid request body" });
    return;
  }
  console.error("Request failed", err.code || err.name);
  res.status(500).json({ error: "Unable to complete request" });
};
app.use(errors);
