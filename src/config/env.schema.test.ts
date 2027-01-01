// @vitest-environment node
import { spawnSync } from "node:child_process";
import { parseServerEnv } from "./env.schema.mjs";

const DATABASE_URL = "postgres://127.0.0.1:1/unused";
const ACCESS = {
  CF_ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com",
  CF_ACCESS_AUD: "a".repeat(64),
  CF_ACCESS_EMAIL: "owner@example.com",
};
const NAMES = Object.keys(ACCESS) as (keyof typeof ACCESS)[];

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
      CF_ACCESS_TEAM_DOMAIN: "",
      CF_ACCESS_AUD: "",
      CF_ACCESS_EMAIL: "",
      ALLOW_UNAUTHENTICATED: "true",
    }),
  ).toEqual({
    DATABASE_URL,
    NODE_ENV: "production",
    AI_PROVIDER: "xai",
    ALLOW_UNAUTHENTICATED: "true",
  });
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
      parseServerEnv({
        DATABASE_URL,
        NODE_ENV: "test",
        VAPID_SUBJECT: subject,
      }).VAPID_SUBJECT,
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
    CF_ACCESS_EMAIL: "owner@example.com",
  });

  expect(env.CF_ACCESS_TEAM_DOMAIN).toBe("team.cloudflareaccess.com");
  expect(env.CF_ACCESS_AUD).toBe("a".repeat(64));
});

it.each(NAMES)("requires %s in production", (name) => {
  expect(() =>
    parseServerEnv({
      DATABASE_URL,
      NODE_ENV: "production",
      ...ACCESS,
      [name]: "",
    }),
  ).toThrow(name);
});

it.each([undefined, "production"])(
  "requires all of Access when none is set (NODE_ENV=%s)",
  (NODE_ENV) => {
    const parse = () => parseServerEnv({ DATABASE_URL, NODE_ENV });

    for (const name of NAMES) expect(parse).toThrow(name);
  },
);

it.each([
  ...NAMES.map((name) => [name]),
  ...NAMES.map((name) => NAMES.filter((other) => other !== name)),
])("refuses a partial Access setup despite the flag: %s %s", (...set) => {
  const parse = () =>
    parseServerEnv({
      DATABASE_URL,
      ALLOW_UNAUTHENTICATED: "true",
      ...Object.fromEntries(set.map((name) => [name, ACCESS[name!]])),
    });

  expect(parse).toThrow("Required when");
});

it.each([
  '"owner@example.com"',
  "<owner@example.com>",
  "mailto:owner@example.com",
])("rejects CF_ACCESS_EMAIL=%s", (email) => {
  expect(() =>
    parseServerEnv({ DATABASE_URL, ...ACCESS, CF_ACCESS_EMAIL: email }),
  ).toThrow("CF_ACCESS_EMAIL");
});

it("normalises CF_ACCESS_EMAIL", () => {
  const env = parseServerEnv({
    DATABASE_URL,
    ...ACCESS,
    CF_ACCESS_EMAIL: " Owner@EXAMPLE.com\n",
  });

  expect(env.CF_ACCESS_EMAIL).toBe("owner@example.com");
});

it.each<[string, Record<string, string>]>([
  ["VAPID_SUBJECT", { VAPID_SUBJECT: "me@example.com" }],
  [
    "CF_ACCESS_EMAIL",
    { ...ACCESS, NODE_ENV: "production", CF_ACCESS_EMAIL: "" },
  ],
])("stops boot.mjs before it starts: %s", (name, vars) => {
  const boot = spawnSync(process.execPath, ["boot.mjs"], {
    env: { ...process.env, DATABASE_URL, ...vars },
    encoding: "utf-8",
    timeout: 4000,
  });

  expect(boot.status).toBe(1);
  expect(boot.stderr).toContain("Invalid server environment variables");
  expect(boot.stderr).toContain(name);
});

const MCP_AUD = "c".repeat(64);

it("reads the MCP variables", () => {
  const env = parseServerEnv({
    DATABASE_URL,
    ...ACCESS,
    CF_ACCESS_MCP_AUD: MCP_AUD,
    CF_ACCESS_MCP_CLIENT_IDS: "a1.access, b2.access",
    MCP_ALLOW_WRITES: "false",
  });

  expect(env.CF_ACCESS_MCP_CLIENT_IDS).toEqual(["a1.access", "b2.access"]);
});

it.each<[string, Record<string, string>]>([
  ["CF_ACCESS_MCP_AUD", { CF_ACCESS_MCP_AUD: "abc" }],
  ["CF_ACCESS_MCP_AUD", { CF_ACCESS_MCP_AUD: ACCESS.CF_ACCESS_AUD }],
  ["CF_ACCESS_MCP_CLIENT_IDS", { CF_ACCESS_MCP_CLIENT_IDS: "a-secret" }],
  ["CF_ACCESS_MCP_CLIENT_IDS", { CF_ACCESS_MCP_CLIENT_IDS: "a.access," }],
  ["MCP_ALLOW_WRITES", { MCP_ALLOW_WRITES: "yes" }],
])("refuses an invalid %s: %j", (name, vars) => {
  expect(() => parseServerEnv({ DATABASE_URL, ...ACCESS, ...vars })).toThrow(
    name,
  );
});

it.each<[string, Record<string, string>]>([
  ["CF_ACCESS_MCP_AUD", { CF_ACCESS_MCP_AUD: MCP_AUD }],
  ["CF_ACCESS_MCP_CLIENT_IDS", { CF_ACCESS_MCP_CLIENT_IDS: "a.access" }],
])("requires the other Access variables with %s", (_name, vars) => {
  const parse = () =>
    parseServerEnv({ DATABASE_URL, ALLOW_UNAUTHENTICATED: "true", ...vars });

  for (const name of NAMES) expect(parse).toThrow(name);
});
