import { z } from "zod";
export function serviceUrl(raw: string | undefined) {
  if (!raw?.trim()) return "";
  try {
    const url = new URL(raw);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return "";
    return url.href.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

const machineKeys = z.array(
  z.object({
    workspace: z.uuid().toLowerCase(),
    scope: z.enum(["search", "delivery", "events", "sources"]),
    connectionId: z.uuid().optional(),
    digest: z
      .string()
      .regex(/^[a-f0-9]{64}$/i)
      .toLowerCase(),
  }),
);
export function configuredKeys() {
  try {
    const keys = machineKeys.parse(
      JSON.parse(process.env.MACHINE_KEYS || "[]"),
    );
    // Reusing a token across tenants or actions makes its authority ambiguous.
    if (new Set(keys.map((k) => k.digest)).size === keys.length) return keys;
  } catch {
    // Invalid server configuration must never be echoed to callers.
  }
  return null;
}

export function discoveryHook(w: string) {
  try {
    const base = serviceUrl(
      process.env.N8N_INTERNAL_URL || process.env.N8N_URL,
    );
    const keys = z
      .array(
        z.object({
          workspace: z.uuid().toLowerCase(),
          token: z.string().regex(/^[A-Za-z0-9._~-]{32,256}$/),
        }),
      )
      .parse(JSON.parse(process.env.N8N_DISCOVERY_KEYS || "[]"));
    if (
      !base ||
      new Set(keys.map((k) => k.token)).size !== keys.length ||
      new Set(keys.map((k) => k.workspace)).size !== keys.length
    )
      return null;
    const match = keys.find((k) => k.workspace === w.toLowerCase());
    if (
      !match ||
      !configuredKeys()?.some(
        (k) => k.workspace === match.workspace && k.scope === "search",
      )
    )
      return null;
    return {
      url: base + "/webhook/ci360-discovery-" + match.workspace,
      token: match.token,
    };
  } catch {
    return null;
  }
}
