import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const cmd = process.argv[2] || "status";
const pidDir = join(".local", "pids");
mkdirSync(pidDir, { recursive: true });
const pidFile = join(pidDir, "runtime.json");

function loadEnv() {
  if (!existsSync(".env")) return {};
  const out = {};
  for (const line of readFileSync(".env", "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
  return out;
}

async function probe(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
    return { ok: r.ok, status: r.status };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "unreachable" };
  }
}

async function doctor() {
  const env = loadEnv();
  const port = Number(env.PORT || 4180);
  const n8nUrl = env.N8N_URL || "http://127.0.0.1:5678";
  const nodeVer = process.version;
  const n8nCheck = spawnSync(
    process.platform === "win32" ? "cmd.exe" : "n8n",
    process.platform === "win32" ? ["/c", "n8n", "--version"] : ["--version"],
    { encoding: "utf8" },
  );
  const api = await probe(`http://127.0.0.1:${port}/health`);
  const n8n = await probe(`${n8nUrl.replace(/\/+$/, "")}/healthz`);
  console.log(
    JSON.stringify(
      {
        node: nodeVer,
        envPresent: existsSync(".env"),
        distBuilt: existsSync("dist/index.html"),
        databaseConfigured: Boolean(env.DATABASE_URL),
        demoMode: env.DEMO === "true",
        n8nCli: n8nCheck.status === 0 ? n8nCheck.stdout.trim() : "missing",
        apiHealth: api,
        n8nHealth: n8n,
        dashboardUrl: `http://127.0.0.1:${port}`,
        n8nEditorUrl: n8nUrl,
      },
      null,
      2,
    ),
  );
}

async function up() {
  const env = loadEnv();
  if (!existsSync(".env") || !env.DATABASE_URL) {
    console.error(
      "Missing .env with DATABASE_URL. Run node tools-setup.mjs first.",
    );
    process.exit(1);
  }
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const mig = spawnSync(npm, ["run", "migrate"], {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (mig.status !== 0) process.exit(mig.status || 1);

  const procs = {};
  const api = spawn(
    process.execPath,
    ["--env-file=.env", "--import", "tsx", "apps/api/server.ts"],
    { detached: true, stdio: "ignore" },
  );
  api.unref();
  procs.api = api.pid;

  if (env.WORKER_IN_APP !== "true") {
    const worker = spawn(
      process.execPath,
      ["--env-file=.env", "--import", "tsx", "apps/api/worker.ts"],
      { detached: true, stdio: "ignore" },
    );
    worker.unref();
    procs.worker = worker.pid;
  }

  writeFileSync(pidFile, JSON.stringify(procs, null, 2));
  const port = Number(env.PORT || 4180);
  for (let i = 0; i < 15; i++) {
    if ((await probe(`http://127.0.0.1:${port}/health`)).ok) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  console.log(`CI360Degrees local stack started at http://127.0.0.1:${port}`);
  await doctor();
}

function down() {
  if (!existsSync(pidFile)) {
    console.log("No managed local PID file found.");
    return;
  }
  const procs = JSON.parse(readFileSync(pidFile, "utf8"));
  for (const [name, pid] of Object.entries(procs)) {
    if (!pid) continue;
    try {
      process.kill(Number(pid), "SIGTERM");
      console.log(`Stopped ${name} (PID ${pid})`);
    } catch {
      console.log(`${name} (PID ${pid}) was not running`);
    }
  }
  rmSync(pidFile, { force: true });
}

if (cmd === "up") await up();
else if (cmd === "down") down();
else await doctor();
