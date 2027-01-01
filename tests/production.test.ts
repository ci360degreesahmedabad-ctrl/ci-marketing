import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import "dotenv/config";
const base = "http://127.0.0.1:4184";
async function start(
  extra: Record<string, string>,
  entry = ["--import", "tsx", "apps/api/server.ts"],
) {
  const child = spawn(process.execPath, entry, {
    env: {
      ...process.env,
      DATABASE_URL: process.env.TEST_DATABASE_URL,
      NODE_ENV: "production",
      DEMO: "false",
      PORT: "4184",
      ACCOUNT_RELAY: "",
      ACCOUNT_KEY: "",
      PRODUCT_NAME: "",
      ...extra,
    },
  });
  let log = "";
  for (const s of [child.stdout, child.stderr])
    s.on("data", (d) => (log += String(d)));
  for (let i = 0; !log.includes("listening"); i++) {
    assert.ok(i < 100 && child.exitCode === null, log);
    await new Promise((r) => setTimeout(r, 100));
  }
  return {
    log: () => log,
    stop: async () => {
      child.kill();
      await once(child, "exit");
    },
  };
}
function client() {
  let cookie = "",
    csrf = "";
  const call = async (path: string, body?: object) => {
    const res = await fetch(base + "/api/v1/" + path, {
      method: body ? "POST" : "GET",
      headers: {
        "content-type": "application/json",
        "x-astra": "1",
        "x-csrf": csrf,
        cookie,
      },
      body: body && JSON.stringify(body),
    });
    const set = res.headers.get("set-cookie") || "";
    if (set) cookie = set.split(";")[0];
    const out = await res.json();
    if (out.csrf) csrf = out.csrf;
    return { status: res.status, body: out, set };
  };
  return call;
}
test(
  "production super admin, invitations and resets without email",
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    assert.ok(
      new URL(process.env.TEST_DATABASE_URL!).pathname.endsWith("_test"),
    );
    const email = "admin-" + randomUUID() + "@example.test",
      mate = "mate-" + randomUUID() + "@example.test",
      password = randomUUID();
    let server = await start({
      SUPER_ADMIN_EMAIL: " " + email.toUpperCase() + " ",
      SUPER_ADMIN_PASSWORD: password,
    });
    t.after(() => server.stop());
    const admin = client(),
      member = client();
    // Nobody gets in without credentials.
    assert.equal((await admin("auth/demo", {})).status, 404);
    const cfg = (await admin("auth/config")).body;
    assert.equal(cfg.signup, false);
    assert.equal(cfg.brand, "CI360Degrees Marketing Automation");
    const outsider = { email: mate, password, workspace: "X", zone: "UTC" };
    assert.equal((await admin("auth/signup", outsider)).status, 503);
    for (const x of [email, mate])
      assert.equal(
        (await admin("auth/request", { email: x, kind: "reset" })).status,
        503,
      );
    assert.equal(
      (await admin("auth/login", { email, password: "wrong" })).status,
      401,
    );
    const login = await admin("auth/login", { email, password });
    assert.equal(login.status, 200);
    assert.match(login.set, /^__Host-astra=.*HttpOnly; Secure/);
    const me = (await admin("workspaces")).body;
    assert.deepEqual([me.superAdmin, me.role, me.demo], [true, "owner", 0]);
    assert.deepEqual((await admin("companies")).body.items, []);
    // Invite by code. Only the invited address can use it, once.
    const { token } = (
      await admin("team/invite", { email: mate, role: "editor" })
    ).body;
    const join = { email: mate, password: "first-password", invite: token };
    assert.equal(
      (await member("auth/join", { ...join, email: "x" + mate })).status,
      400,
    );
    assert.equal(
      (await member("auth/join", { ...join, password: "short" })).status,
      422,
    );
    assert.equal((await member("auth/join", join)).status, 200);
    assert.equal((await member("auth/join", join)).status, 400);
    const again = (await admin("team/invite", { email: mate, role: "member" }))
      .body.token;
    assert.equal(
      (await client()("auth/join", { ...join, invite: again })).status,
      409,
    );
    // Only the super admin resets passwords, and never their own here.
    const people = (await member("team")).body.members;
    const id = (e: string) =>
      people.find((m: { email: string }) => m.email === e).id;
    assert.equal((await member(`team/${id(email)}/reset`, {})).status, 403);
    assert.equal((await admin(`team/${me.id}/reset`, {})).status, 404);
    assert.equal((await admin(`team/${me.id}/revoke`, {})).status, 403);
    const { reset } = (await admin(`team/${id(mate)}/reset`, {})).body;
    assert.equal(
      (
        await client()("auth/confirm", {
          token: reset,
          password: "second-password",
        })
      ).status,
      200,
    );
    assert.equal((await member("team")).status, 401);
    const signIn = async (e: string, p: string) =>
      (await client()("auth/login", { email: e, password: p })).status;
    assert.equal(await signIn(mate, "first-password"), 401);
    assert.equal(await signIn(mate, "second-password"), 200);
    // Restarting with a new password replaces the old one and ends sessions.
    await server.stop();
    server = await start({
      SUPER_ADMIN_EMAIL: email,
      SUPER_ADMIN_PASSWORD: "replaced-password",
      PRODUCT_NAME: "Custom Agency Desk",
    });
    assert.equal((await admin("auth/config")).body.brand, "Custom Agency Desk");
    assert.equal((await admin("workspaces")).status, 401);
    assert.equal(await signIn(email, password), 401);
    assert.equal(await signIn(email, "replaced-password"), 200);
    // An unchanged restart keeps sessions. Bad settings are named, not fatal.
    await admin("auth/login", { email, password: "replaced-password" });
    await server.stop();
    server = await start({
      SUPER_ADMIN_EMAIL: email,
      SUPER_ADMIN_PASSWORD: "short",
    });
    assert.match(server.log(), /SUPER_ADMIN_PASSWORD must have 12/);
    const kept = (await admin("workspaces")).body;
    assert.equal(kept.memberships.length, 1);
    // Leftover demo settings never open a site that has a super admin.
    await server.stop();
    server = await start(
      {
        SUPER_ADMIN_EMAIL: email,
        SUPER_ADMIN_PASSWORD: "replaced-password",
        DEMO: "true",
        NODE_ENV: "development",
        WORKER_IN_APP: "false",
      },
      ["server.mjs"],
    );
    const visitor = client();
    assert.equal((await visitor("auth/config")).body.demo, false);
    assert.equal((await visitor("auth/demo", {})).status, 404);
    assert.equal(await signIn(email, "replaced-password"), 200);
  },
);
