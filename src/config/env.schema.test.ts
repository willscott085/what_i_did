// @vitest-environment node
import { spawnSync } from "node:child_process";
import { parseServerEnv } from "./env.schema.mjs";

const DATABASE_URL = "postgres://127.0.0.1:1/unused";

it("treats empty optional values as unset", () => {
  expect(
    parseServerEnv({
      DATABASE_URL,
      NODE_ENV: "",
      AI_PROVIDER: "",
      AI_API_KEY: "",
      VAPID_PUBLIC_KEY: "",
      VAPID_PRIVATE_KEY: "",
      VAPID_SUBJECT: "",
    }),
  ).toEqual({ DATABASE_URL, NODE_ENV: "production", AI_PROVIDER: "xai" });
});

it.each([undefined, ""])("requires DATABASE_URL (%j)", (value) => {
  expect(() => parseServerEnv({ DATABASE_URL: value })).toThrow("DATABASE_URL");
});

it.each([
  ["NODE_ENV", "prod"],
  ["AI_PROVIDER", "openai"],
  ["VAPID_SUBJECT", "me@example.com"],
  ["VAPID_SUBJECT", "example.com"],
  ["VAPID_SUBJECT", "http://example.com"],
])("rejects %s=%s", (name, value) => {
  expect(() => parseServerEnv({ DATABASE_URL, [name]: value })).toThrow(name);
});

it.each(["mailto:me@example.com", "https://example.com/contact"])(
  "accepts VAPID_SUBJECT=%s",
  (subject) => {
    expect(
      parseServerEnv({ DATABASE_URL, VAPID_SUBJECT: subject }).VAPID_SUBJECT,
    ).toBe(subject);
  },
);

it.each([
  "https://team.cloudflareaccess.com/",
  " Team.CloudflareAccess.com\n",
  "HTTP://team.cloudflareaccess.com//",
])("normalises CF_ACCESS_TEAM_DOMAIN=%j", (domain) => {
  const env = parseServerEnv({
    DATABASE_URL,
    CF_ACCESS_TEAM_DOMAIN: domain,
    CF_ACCESS_AUD: ` ${"a".repeat(64)}\n`,
  });

  expect(env.CF_ACCESS_TEAM_DOMAIN).toBe("team.cloudflareaccess.com");
  expect(env.CF_ACCESS_AUD).toBe("a".repeat(64));
});

it("stops boot.mjs before it starts on an invalid environment", () => {
  const boot = spawnSync(process.execPath, ["boot.mjs"], {
    env: { ...process.env, DATABASE_URL, VAPID_SUBJECT: "me@example.com" },
    encoding: "utf-8",
    timeout: 4000,
  });

  expect(boot.status).toBe(1);
  expect(boot.stderr).toContain("Invalid server environment variables");
});
