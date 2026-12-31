import { Router, type Request, type Response } from "express";
import { hash as hashPassword, verify } from "@node-rs/argon2";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import {
  check,
  demo,
  hash,
  id,
  one,
  rows,
  run,
  scope,
  secret,
  tx,
  type DB,
  type Row,
} from "./db";
import { name, zone } from "../../packages/shared/index";
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user: Row;
    }
  }
}
export const auth = Router();
const address = z.email().max(254).toLowerCase();
const password = z.string().min(12).max(128);
const key = z.string().length(64);
// Argon2id is the default algorithm; these are its memory, time and thread costs.
const strength = { memoryCost: 65536, timeCost: 3, parallelism: 4 };
const secure = process.env.NODE_ENV === "production";
const cookie = secure ? "__Host-astra" : "astra";
const current = (req: Request) =>
  hash(
    req.headers.cookie
      ?.split("; ")
      .find((s) => s.startsWith(cookie + "="))
      ?.slice(cookie.length + 1) || "",
  );
const session = async (
  req: Request,
  res: Response,
  w: string,
  memberId: string,
) => {
  const token = secret(),
    csrf = secret();
  await tx(async (db) => {
    await run("DELETE FROM sessions WHERE tokenHash=?", [current(req)], db);
    await scope(w, db).add("sessions", {
      memberId,
      tokenHash: hash(token),
      csrf,
      expires: new Date(Date.now() + 43200000),
    });
  });
  res
    .cookie(cookie, token, {
      httpOnly: true,
      secure,
      sameSite: "strict",
      maxAge: 43200000,
      path: "/",
    })
    .json({ csrf });
};
export async function notify(email: string, kind: string, token: string) {
  if (demo) return;
  const relay = process.env.ACCOUNT_RELAY;
  check(
    relay?.startsWith("https://") && process.env.ACCOUNT_KEY,
    "Account email is not configured",
    503,
  );
  const result = await fetch(relay!, {
    method: "POST",
    redirect: "error",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + process.env.ACCOUNT_KEY,
    },
    body: JSON.stringify({ email, kind, token }),
    signal: AbortSignal.timeout(10000),
  });
  check(result.ok, "Account notification unavailable", 503);
}
async function issue(email: string, userId: string, kind: string) {
  const token = secret();
  await run(
    "INSERT INTO tokens(id,userId,kind,expires) VALUES(?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 30 MINUTE))",
    [hash(token), userId, kind],
  );
  await notify(email, kind, token);
}
export async function register(
  email: string,
  pass: string,
  workspace: string,
  tz: string,
  isDemo = false,
) {
  const userId = id(),
    w = id(),
    passwordHash = await hashPassword(pass, strength);
  await tx(async (db) => {
    await run(
      "INSERT INTO users(id,email,passwordHash,verified) VALUES(?,?,?,?)",
      [userId, email, passwordHash, demo],
      db,
    );
    await run(
      "INSERT INTO workspaces(id,name,zone,demo) VALUES(?,?,?,?)",
      [w, workspace, tz, isDemo],
      db,
    );
    await scope(w, db).add("members", { userId, role: "owner" });
  });
  return { userId, w };
}
auth.get("/config", (_req, res) => {
  res.json({ demo, brand: process.env.PRODUCT_NAME || "Astra" });
});
const attempts = {
  limit: 35,
  windowMs: 900000,
  message: { error: "Please try again later." },
};
// Successful sign-ins do not count, so one office can share an address.
auth.use(
  ["/login", "/demo"],
  rateLimit({ ...attempts, skipSuccessfulRequests: true }),
);
auth.use(["/signup", "/request", "/confirm"], rateLimit(attempts));
auth.post("/signup", async (req, res) => {
  const x = z
    .object({ email: address, password, workspace: name, zone })
    .parse(req.body);
  if (!demo)
    check(
      process.env.ACCOUNT_RELAY && process.env.ACCOUNT_KEY,
      "Configure account email before registering",
      503,
    );
  const { userId } = await register(x.email, x.password, x.workspace, x.zone);
  if (!demo) await issue(x.email, userId, "verify");
  res.json({
    message: demo
      ? "Account created. Sign in."
      : "Check your email for a verification code.",
  });
});
auth.post("/login", async (req, res) => {
  const x = z
    .object({
      email: address,
      password: z.string().max(128),
      invite: key.optional(),
    })
    .parse(req.body);
  const u = await one("SELECT * FROM users WHERE email=?", [x.email]);
  check(
    u && (await verify(u.passwordHash, x.password)),
    "Incorrect email or password",
    401,
  );
  check(u.verified, "Verify your email first", 403);
  let m = await one(
    "SELECT * FROM members WHERE userId=? AND role!='revoked' ORDER BY created LIMIT 1",
    [u.id],
  );
  if (x.invite)
    m = await tx(async (db) => {
      const inv = await one(
        "SELECT * FROM invites WHERE tokenHash=? AND email=? AND used=0 AND expires>UTC_TIMESTAMP() FOR UPDATE",
        [hash(x.invite!), u.email],
        db,
      );
      check(inv, "Invalid or expired invite", 400);
      const s = scope(inv.w, db);
      await s.update("invites", inv.id, { used: 1 });
      const past = await s.first(
        "SELECT * FROM members WHERE w=? AND userId=? FOR UPDATE",
        [u.id],
      );
      check(!past || past.role === "revoked", "Already a member", 409);
      if (past) await s.update("members", past.id, { role: inv.role });
      const member =
        past?.id || (await s.add("members", { userId: u.id, role: inv.role }));
      await s.audit("invite.accept", inv.id, member);
      return s.get("members", member);
    });
  check(m, "No active workspace", 403);
  await session(req, res, m.w, m.id);
});
auth.post("/demo", async (req, res) => {
  check(demo);
  const m = await one(
    "SELECT m.* FROM members m JOIN users u ON u.id=m.userId JOIN workspaces w ON w.id=m.w WHERE u.email='alex@example.test' AND w.demo=1 AND m.role='owner'",
  );
  check(m, "Run npm run seed first", 409);
  await session(req, res, m.w, m.id);
});
auth.post("/request", async (req, res) => {
  const { email, kind } = z
    .object({ email: address, kind: z.enum(["verify", "reset"]) })
    .parse(req.body);
  const u = await one("SELECT id FROM users WHERE email=?", [email]);
  if (u && !demo) await issue(email, u.id, kind);
  res.json({ message: "If eligible, check your email for a code." });
});
auth.post("/confirm", async (req, res) => {
  const data = z
    .object({ token: key, password: password.optional() })
    .parse(req.body);
  await tx(async (db) => {
    const row = await one(
      "SELECT * FROM tokens WHERE id=? AND expires>UTC_TIMESTAMP() FOR UPDATE",
      [hash(data.token)],
      db,
    );
    check(row, "Invalid or expired code", 400);
    if (row.kind === "verify")
      await run("UPDATE users SET verified=1 WHERE id=?", [row.userId], db);
    else {
      await run(
        "UPDATE users SET passwordHash=? WHERE id=?",
        [
          await hashPassword(password.parse(data.password), strength),
          row.userId,
        ],
        db,
      );
      await run(
        "DELETE s FROM sessions s JOIN members m ON s.w=m.w AND s.memberId=m.id WHERE m.userId=?",
        [row.userId],
        db,
      );
    }
    await run(
      "DELETE FROM tokens WHERE userId=? AND kind=?",
      [row.userId, row.kind],
      db,
    );
  });
  res.json({ message: "Confirmed. Sign in." });
});
export async function identify(req: Request, res: Response, next: () => void) {
  const u = await one(
    'SELECT m.id,m.userId,m.w,m.role,u.email,s.csrf,w.zone,w.name,w.demo,w.retentionDays FROM sessions s JOIN members m ON m.w=s.w AND s.memberId=m.id JOIN workspaces w ON w.id=m.w JOIN users u ON m.userId=u.id WHERE s.tokenHash=? AND s.expires>UTC_TIMESTAMP() AND m.role IN ("owner","editor","member")',
    [current(req)],
  );
  check(u, "Sign in required", 401);
  if (req.method !== "GET")
    check(req.get("x-csrf") === u.csrf, "Refresh your session", 403);
  req.user = u;
  next();
}
export const account = Router();
account.get("/workspaces", async (req, res) => {
  const memberships = await rows(
    'SELECT w.id,w.name FROM members m JOIN workspaces w ON w.id=m.w WHERE m.userId=? AND m.role IN ("owner","editor","member")',
    [req.user.userId],
  );
  res.json({ ...req.user, memberships });
});
account.post("/workspaces/:id", async (req, res) => {
  const m = await one(
    'SELECT * FROM members WHERE userId=? AND w=? AND role IN ("owner","editor","member")',
    [req.user.userId, req.params.id],
  );
  check(m);
  await session(req, res, m.w, m.id);
});
account.post("/auth/logout", async (req, res) => {
  await run("DELETE FROM sessions WHERE tokenHash=?", [current(req)]);
  res.clearCookie(cookie, { path: "/", secure }).json({ ok: true });
});
export function owner(u: Row) {
  check(u.role === "owner", "Owner access required", 403);
}
export function editor(u: Row) {
  check(u.role !== "member", "Editor access required", 403);
}
export async function workspaceLock(db: DB, w: string) {
  return one("SELECT * FROM workspaces WHERE id=? FOR UPDATE", [w], db);
}
