// Plain JavaScript because `boot.mjs` imports it under Node without a build.
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { z } from "zod";

/**
 * Read a Docker secret from /run/secrets/<name>.
 * Returns undefined if the file doesn't exist (not running in Swarm/Compose
 * secrets mode, or the secret wasn't mounted).
 */
function readSecret(name) {
  try {
    return readFileSync(`/run/secrets/${name}`, "utf-8").trim();
  } catch {
    return undefined;
  }
}

const accessAudience = z
  .string()
  .trim()
  .regex(/^[0-9a-f]{64}$/, "Must be the 64-character Application Audience tag");

const serverSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .optional()
      .default("production"),
    DATABASE_URL: z.string(),
    AI_PROVIDER: z.enum(["xai"]).optional().default("xai"),
    AI_API_KEY: z.string().optional(),
    // Web Push (VAPID) — all optional; push notifications stay disabled if unset
    VAPID_PUBLIC_KEY: z.string().optional(),
    VAPID_PRIVATE_KEY: z.string().optional(),
    // web-push throws on any other subject, which would fail every push
    VAPID_SUBJECT: z
      .string()
      .refine(
        (value) =>
          URL.canParse(value) &&
          ["mailto:", "https:"].includes(new URL(value).protocol),
        "Must be a mailto: or https: URL",
      )
      .optional(),
    // Cloudflare Access — all three, which only ALLOW_UNAUTHENTICATED=true lets
    // a production server do without
    CF_ACCESS_TEAM_DOMAIN: z
      .string()
      .transform((value) =>
        value
          .trim()
          .toLowerCase()
          .replace(/^https?:\/\//, "")
          .replace(/\/+$/, ""),
      )
      .pipe(
        z
          .string()
          .regex(
            /^[a-z0-9-]+\.cloudflareaccess\.com$/,
            "Must be a host name like team.cloudflareaccess.com",
          ),
      )
      .optional(),
    CF_ACCESS_AUD: accessAudience.optional(),
    // The only email address whose Access token is accepted
    CF_ACCESS_EMAIL: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.email("Must be one bare email address, like you@example.com"))
      .optional(),
    ALLOW_UNAUTHENTICATED: z.enum(["true", "false"]).optional(),
    // Agent access — `/mcp` is off without CF_ACCESS_MCP_AUD
    CF_ACCESS_MCP_AUD: accessAudience.optional(),
    // The ending keeps a client secret from being set here by mistake
    CF_ACCESS_MCP_CLIENT_IDS: z
      .string()
      .transform((value) => value.split(",").map((id) => id.trim()))
      .pipe(
        z.array(
          z
            .string()
            .regex(
              /^[\w-]+\.access$/,
              "Must be client IDs like 0123abcd.access, separated by commas",
            ),
        ),
      )
      .optional(),
    MCP_ALLOW_WRITES: z.enum(["true", "false"]).optional(),
  })
  .superRefine((env, ctx) => {
    const names = ["CF_ACCESS_TEAM_DOMAIN", "CF_ACCESS_AUD", "CF_ACCESS_EMAIL"];
    const set = [
      ...names,
      "CF_ACCESS_MCP_AUD",
      "CF_ACCESS_MCP_CLIENT_IDS",
    ].filter((name) => env[name]);
    if (env.CF_ACCESS_MCP_AUD && env.CF_ACCESS_MCP_AUD === env.CF_ACCESS_AUD) {
      ctx.addIssue({
        code: "custom",
        path: ["CF_ACCESS_MCP_AUD"],
        message: "Must differ from CF_ACCESS_AUD",
      });
    }
    const required =
      set.length > 0 ||
      (env.NODE_ENV === "production" && env.ALLOW_UNAUTHENTICATED !== "true");
    if (!required) return;
    const message = set.length
      ? `Required when ${set.join(" and ")} is set`
      : "Required in production, unless ALLOW_UNAUTHENTICATED=true";
    for (const name of names) {
      if (!env[name]) ctx.addIssue({ code: "custom", path: [name], message });
    }
  });

/** Validate server env vars. An empty string counts as unset. */
export function parseServerEnv(source) {
  // Docker secrets: file at /run/secrets/<name> takes precedence over env var
  const secretOverrides = {
    VAPID_PRIVATE_KEY: readSecret("vapid_private_key"),
    AI_API_KEY: readSecret("ai_api_key"),
  };

  const env = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== ""),
  );
  for (const [key, value] of Object.entries(secretOverrides)) {
    if (value) env[key] = value;
  }

  const parsed = serverSchema.safeParse(env);

  if (!parsed.success) {
    throw new Error(
      `Invalid server environment variables: ${JSON.stringify(parsed.error.flatten().fieldErrors)}`,
    );
  }

  return Object.freeze(parsed.data);
}
