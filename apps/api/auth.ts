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
  pool,
  rows,
  run,
  scope,
  secret,
  tx,
  type DB,
  type Row,
} from "./db";
import { defaultProductName, name, zone } from "../../packages/shared/index";
export const productName = () =>
  process.env.PRODUCT_NAME?.trim() || defaultProductName;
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
// Checked when no account matches, so timing does not reveal who has one.
const decoy = hashPassword(secret(), strength);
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
// Without email, public signup stays closed and codes are shared by hand.
export const mailer = () =>
  Boolean(
    process.env.ACCOUNT_RELAY?.startsWith("https://") &&
    process.env.ACCOUNT_KEY,
  );
export const superAdmin = (email: string) =>
  email === process.env.SUPER_ADMIN_EMAIL?.trim().toLowerCase();
export async function notify(email: string, kind: string, token: string) {
  if (demo) return;
  check(mailer(), "Account email is not configured", 503);
  const result = await fetch(process.env.ACCOUNT_RELAY!, {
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
export async function code(userId: string, kind: string, db: DB = pool) {
  const token = secret();
  await run(
    "INSERT INTO tokens(id,userId,kind,expires) VALUES(?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 30 MINUTE))",
    [hash(token), userId, kind],
    db,
  );
  return token;
}
const issue = async (email: string, userId: string, kind: string) =>
  notify(email, kind, await code(userId, kind));
const signOut = (userId: string, db: DB) =>
  run(
    "DELETE s FROM sessions s JOIN members m ON s.w=m.w AND s.memberId=m.id WHERE m.userId=?",
    [userId],
    db,
  );
async function addUser(
  email: string,
  passwordHash: string,
  verified: boolean,
  db: DB,
) {
  const userId = id();
  await run(
    "INSERT INTO users(id,email,passwordHash,verified) VALUES(?,?,?,?)",
    [userId, email, passwordHash, verified],
    db,
  );
  return userId;
}
async function addWorkspace(
  userId: string,
  title: string,
  tz: string,
  isDemo: boolean,
  db: DB,
) {
  const w = id();
  await run(
    "INSERT INTO workspaces(id,name,zone,demo) VALUES(?,?,?,?)",
    [w, title, tz, isDemo],
    db,
  );
  await scope(w, db).add("members", { userId, role: "owner" });
  return w;
}
export async function register(
  email: string,
  pass: string,
  workspace: string,
  tz: string,
  isDemo = false,
) {
  const passwordHash = await hashPassword(pass, strength);
  return tx(async (db) => {
    const userId = await addUser(email, passwordHash, demo, db);
    return { userId, w: await addWorkspace(userId, workspace, tz, isDemo, db) };
  });
}
// The settings are the source of truth, so changing the password there and
// restarting also recovers a lost super admin login.
export async function ensureSuperAdmin() {
  const { SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASSWORD } = process.env;
  if (!SUPER_ADMIN_EMAIL && !SUPER_ADMIN_PASSWORD) return;
  const email = address.safeParse(SUPER_ADMIN_EMAIL?.trim()),
    pass = password.safeParse(SUPER_ADMIN_PASSWORD);
  if (!email.success) throw Error("SUPER_ADMIN_EMAIL must be an email address");
  if (!pass.success)
    throw Error("SUPER_ADMIN_PASSWORD must have 12 to 128 characters");
  const old = await one("SELECT * FROM users WHERE email=?", [email.data]);
  const keep = old && (await verify(old.passwordHash, pass.data));
  const passwordHash = keep
    ? old.passwordHash
    : await hashPassword(pass.data, strength);
  await tx(async (db) => {
    const userId =
      old?.id || (await addUser(email.data, passwordHash, true, db));
    if (old)
      await run(
        "UPDATE users SET passwordHash=?,verified=1 WHERE id=?",
        [passwordHash, userId],
        db,
      );
    if (old && !keep) await signOut(userId, db);
    const owned = await one(
      "SELECT id FROM members WHERE userId=? AND role='owner'",
      [userId],
      db,
    );
    if (!owned) await addWorkspace(userId, productName(), "UTC", false, db);
  });
}
auth.get("/config", (_req, res) => {
  res.json({
    demo,
    brand: productName(),
    signup: demo || mailer(),
  });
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
auth.use(["/signup", "/join", "/request", "/confirm"], rateLimit(attempts));
auth.post("/signup", async (req, res) => {
  const x = z
    .object({ email: address, password, workspace: name, zone })
    .parse(req.body);
  check(demo || mailer(), "Ask your workspace owner for an invitation", 503);
  const { userId } = await register(x.email, x.password, x.workspace, x.zone);
  if (!demo) await issue(x.email, userId, "verify");
  res.json({
    message: demo
      ? "Account created. Sign in."
      : "Check your email for a verification code.",
  });
});
const invited = async (token: string, email: string, db: DB) => {
  const inv = await one(
    "SELECT * FROM invites WHERE tokenHash=? AND email=? AND used=0 AND expires>UTC_TIMESTAMP() FOR UPDATE",
    [hash(token), email],
    db,
  );
  check(inv, "Invalid or expired invite", 400);
  return inv;
};
async function accept(inv: Row, userId: string, db: DB) {
  const s = scope(inv.w, db);
  await s.update("invites", inv.id, { used: 1 });
  const past = await s.first(
    "SELECT * FROM members WHERE w=? AND userId=? FOR UPDATE",
    [userId],
  );
  check(!past || past.role === "revoked", "Already a member", 409);
  if (past) await s.update("members", past.id, { role: inv.role });
  const member =
    past?.id || (await s.add("members", { userId, role: inv.role }));
  await s.audit("invite.accept", inv.id, member);
  return s.get("members", member);
}
// An owner chose this address and the code reached its holder, so no
// further verification is needed.
auth.post("/join", async (req, res) => {
  const x = z.object({ email: address, password, invite: key }).parse(req.body);
  const passwordHash = await hashPassword(x.password, strength);
  const m = await tx(async (db) => {
    const inv = await invited(x.invite, x.email, db);
    check(
      !(await one("SELECT id FROM users WHERE email=?", [x.email], db)),
      "You already have an account. Sign in and enter the code there.",
      409,
    );
    return accept(inv, await addUser(x.email, passwordHash, true, db), db);
  });
  await session(req, res, m.w, m.id);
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
  const matches = await verify(u?.passwordHash || (await decoy), x.password);
  check(u && matches, "Incorrect email or password", 401);
  check(u.verified, "Verify your email first", 403);
  let m = await one(
    "SELECT * FROM members WHERE userId=? AND role!='revoked' ORDER BY created LIMIT 1",
    [u.id],
  );
  if (x.invite)
    m = await tx(async (db) =>
      accept(await invited(x.invite!, u.email, db), u.id, db),
    );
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
  // Checked before the lookup, so the reply never reveals who has an account.
  check(demo || mailer(), "Ask your workspace owner for a reset code", 503);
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
      await signOut(row.userId, db);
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
    'SELECT m.id,m.userId,m.w,m.role,u.email,s.csrf,w.zone,w.name,w.demo,w.retentionDays FROM sessions s JOIN members m ON m.w=s.w AND s.memberId=m.id JOIN workspaces w ON w.id=m.w JOIN users u ON m.userId=u.id WHERE s.tokenHash=? AND s.expires>UTC_TIMESTAMP() AND m.role IN ("owner","editor","member") AND (w.demo=0 OR ?)',
    // Sessions opened in a demo end when the site stops being one.
    [current(req), demo],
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
  res.json({
    ...req.user,
    superAdmin: superAdmin(req.user.email),
    memberships,
  });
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
