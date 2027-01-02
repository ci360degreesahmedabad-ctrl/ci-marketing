import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const [, , target, workspace, ...extra] = process.argv;
if (
  !["native", "docker"].includes(target) ||
  (workspace !== undefined && !z.uuid().safeParse(workspace).success) ||
  extra.length
) {
  console.error("Usage: node n8n/prepare.mjs native|docker [workspace-uuid]");
  process.exit(1);
}

const suffix = workspace ? "-" + workspace.toLowerCase() : "";
const dir = join(".local", "n8n", target + suffix);
mkdirSync(dir, { recursive: true });
const scopes = ["search", "delivery", "events"];
if (workspace) scopes.push("sellbird-feed", "discovery", "source-sync");
for (const scope of scopes) {
  const file = scope + ".json";
  const workflow = JSON.parse(
    readFileSync(new URL(file, import.meta.url), "utf8"),
  );
  const start = workflow.nodes.find((n) => n.type === "n8n-nodes-base.webhook");
  const post = workflow.nodes.find(
    (n) =>
      n.type === "n8n-nodes-base.httpRequest" &&
      n.parameters.url.startsWith("http://api:4180/"),
  );
  if (target === "native") {
    const url = new URL(post.parameters.url);
    url.hostname = "127.0.0.1";
    url.port = z.coerce
      .number()
      .int()
      .min(1)
      .max(65535)
      .parse(process.env.CI360_API_PORT || 4180)
      .toString();
    post.parameters.url = url.href;
  }
  // A copied credential ID could silently bind a second workspace to the first.
  if (suffix) {
    workflow.name += " " + workspace.toLowerCase();
    for (const node of workflow.nodes) {
      const credential =
        node.credentials?.httpHeaderAuth ?? node.credentials?.crypto;
      if (credential) {
        credential.id += suffix;
        credential.name += suffix;
      }
    }
    if (start) {
      start.webhookId += suffix;
      if (scope === "events") start.parameters.path += suffix;
      else {
        start.parameters.path = start.parameters.path.replace(
          "CONFIGURE_WORKSPACE_ID",
          workspace.toLowerCase(),
        );
        post.parameters.url = post.parameters.url.replace(
          "CONFIGURE_WORKSPACE_ID",
          workspace.toLowerCase(),
        );
      }
    }
  }
  writeFileSync(join(dir, file), JSON.stringify(workflow, null, 2) + "\n");
}
console.log("Inactive n8n templates written to", dir);
