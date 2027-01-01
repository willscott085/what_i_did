// @vitest-environment node
import { exportJWK, generateKeyPair, SignJWT, UnsecuredJWT } from "jose";
import type { CryptoKey } from "jose";

const TEAM = "team.cloudflareaccess.com";
const ISSUER = `https://${TEAM}`;
const AUD = "a".repeat(64);
const EMAIL = "owner@example.com";
const now = () => Math.floor(Date.now() / 1000);

let key: CryptoKey;
let otherKey: CryptoKey;
let jwks: { keys: object[] };
const certs = vi.fn<typeof fetch>();

beforeAll(async () => {
  const [first, second] = await Promise.all([
    generateKeyPair("RS256"),
    generateKeyPair("RS256"),
  ]);
  key = first.privateKey;
  otherKey = (await generateKeyPair("RS256")).privateKey;
  // Access publishes two keys at a time.
  jwks = {
    keys: [
      { ...(await exportJWK(first.publicKey)), kid: "k1", alg: "RS256" },
      { ...(await exportJWK(second.publicKey)), kid: "k2", alg: "RS256" },
    ],
  };
});

beforeEach(() => {
  certs.mockReset().mockImplementation(async () => Response.json(jwks));
  vi.stubGlobal("fetch", certs);
  for (const level of ["info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.doUnmock("./built");
});

/** The config is read on import, so each case loads its own copy. */
async function load(domain = TEAM, aud = AUD, email = EMAIL) {
  vi.resetModules();
  vi.stubEnv("CF_ACCESS_TEAM_DOMAIN", domain);
  vi.stubEnv("CF_ACCESS_AUD", aud);
  vi.stubEnv("CF_ACCESS_EMAIL", email);
  return (await import("./access")).checkAccess;
}

const request = (token?: string) =>
  new Request("http://app.test/", {
    headers: token ? { "cf-access-jwt-assertion": token } : {},
  });

type Claims = { iss?: string; aud?: string; exp?: number | null };

function sign(
  { iss = ISSUER, aud = AUD, exp = now() + 300 }: Claims = {},
  kid: string | null = "k1",
  signingKey = key,
  claims: Record<string, string> = { email: EMAIL },
) {
  const jwt = new SignJWT(claims).setIssuer(iss).setAudience(aud);
  if (exp !== null) jwt.setExpirationTime(exp);
  return jwt
    .setProtectedHeader({ alg: "RS256", ...(kid !== null && { kid }) })
    .sign(signingKey);
}

it("accepts a valid token, using the team's certs URL", async () => {
  const checkAccess = await load();

  expect(await checkAccess(request(await sign()))).toBeNull();
  expect(String(certs.mock.calls[0][0])).toBe(`${ISSUER}/cdn-cgi/access/certs`);
});

it.each<[string, () => string | undefined | Promise<string>]>([
  ["no token", () => undefined],
  ["not a JWT", () => "nonsense"],
  ["wrong audience", () => sign({ aud: "b".repeat(64) })],
  ["wrong issuer", () => sign({ iss: "https://x.cloudflareaccess.com" })],
  ["expired", () => sign({ exp: now() - 120 })],
  ["no expiry", () => sign({ exp: null })],
  ["unknown key id", () => sign({}, "k9")],
  ["signed by another key", () => sign({}, "k1", otherKey)],
  [
    "alg none",
    () =>
      new UnsecuredJWT({ email: EMAIL })
        .setIssuer(ISSUER)
        .setAudience(AUD)
        .setExpirationTime("5m")
        .encode(),
  ],
  [
    "alg HS256",
    () =>
      new SignJWT({ email: EMAIL })
        .setProtectedHeader({ alg: "HS256", kid: "k1" })
        .setIssuer(ISSUER)
        .setAudience(AUD)
        .setExpirationTime("5m")
        .sign(new TextEncoder().encode("s".repeat(32))),
  ],
  ["no key id", () => sign({}, null, otherKey)],
])("refuses with 403: %s", async (_name, token) => {
  const checkAccess = await load();

  const res = await checkAccess(request(await token()));

  expect(res?.status).toBe(403);
  expect(res?.headers.get("cache-control")).toBe("no-store");
});

it.each<[string, Record<string, string>]>([
  ["another email", { email: "someone@example.com" }],
  ["no email", {}],
  ["a service token", { common_name: "abc123.access" }],
])("refuses with 403: %s", async (_name, claims) => {
  const checkAccess = await load();

  const res = await checkAccess(request(await sign({}, "k1", key, claims)));

  expect(res?.status).toBe(403);
});

it("ignores the case of the token's email", async () => {
  const checkAccess = await load();
  const token = await sign({}, "k1", key, { email: "Owner@Example.com" });

  expect(await checkAccess(request(token))).toBeNull();
});

it.each<[string, () => Promise<Response>]>([
  ["the fetch fails", () => Promise.reject(new TypeError("fetch failed"))],
  ["they answer 500", async () => new Response("", { status: 500 })],
  ["they are not JSON", async () => new Response("<html>")],
  ["they are not a key set", async () => Response.json({})],
])("answers 503 when the certs are unavailable: %s", async (_name, reply) => {
  certs.mockImplementation(reply);
  const checkAccess = await load();

  expect((await checkAccess(request(await sign())))?.status).toBe(503);
});

it("lets everything through, with a warning, when all are unset", async () => {
  const checkAccess = await load("", "", "");

  expect(await checkAccess(request())).toBeNull();
  expect(await checkAccess(request("nonsense"))).toBeNull();
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("WARNING"));
  expect(certs).not.toHaveBeenCalled();
});

it.each([
  [TEAM, ""],
  ["", AUD],
])("refuses to start with only one set (%j, %j)", async (domain, aud) => {
  await expect(load(domain, aud)).rejects.toThrow("Required when");
});

/** As in the output of `vite build`, with a NODE_ENV that does not say so. */
function loadBuilt(allow: string) {
  vi.doMock("./built", () => ({ isBuilt: true }));
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("ALLOW_UNAUTHENTICATED", allow);
  return load("", "", "");
}

it.each(["", "false"])(
  "a built server without Access refuses to load (flag %j)",
  async (allow) => {
    await expect(loadBuilt(allow)).rejects.toThrow(
      "unless ALLOW_UNAUTHENTICATED=true",
    );
  },
);

it("a built server loads without Access, with a warning, if allowed", async () => {
  const checkAccess = await loadBuilt("true");

  expect(await checkAccess(request())).toBeNull();
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("WARNING"));
});

describe("the two audiences", () => {
  const MCP_AUD = "c".repeat(64);
  const CLIENT = "abc123.access";

  async function loadMcp() {
    vi.stubEnv("CF_ACCESS_MCP_AUD", MCP_AUD);
    vi.stubEnv("CF_ACCESS_MCP_CLIENT_IDS", `other.access, ${CLIENT}`);
    await load();
    return import("./access");
  }

  const signed = (aud: string, claims: Record<string, string>) =>
    sign({ aud }, "k1", key, claims);

  it.each<[string, "app" | "mcp", string]>([
    ["the MCP audience for the app", "app", MCP_AUD],
    ["the app audience for MCP", "mcp", AUD],
  ])("refuses %s", async (_name, target, aud) => {
    const { checkAccess } = await loadMcp();
    const token = await signed(aud, { email: EMAIL });

    expect((await checkAccess(request(token), target))?.status).toBe(403);
  });

  it("refuses a service token for the app", async () => {
    const { checkAccess } = await loadMcp();

    for (const aud of [AUD, MCP_AUD]) {
      const token = await signed(aud, { common_name: CLIENT });
      expect((await checkAccess(request(token), "app"))?.status).toBe(403);
    }
  });

  it("takes the owner at /mcp, as `user`", async () => {
    const { checkAccess, mcpActor } = await loadMcp();
    const req = request(await signed(MCP_AUD, { email: EMAIL }));

    expect(await checkAccess(req, "mcp")).toBeNull();
    expect(mcpActor(req)).toBe("user");
  });

  it("takes a listed service token at /mcp, as its client ID", async () => {
    const { checkAccess, mcpActor } = await loadMcp();
    const req = request(await signed(MCP_AUD, { common_name: CLIENT }));

    expect(await checkAccess(req, "mcp")).toBeNull();
    expect(mcpActor(req)).toBe(CLIENT);
  });

  it.each<[string, Record<string, string>]>([
    ["another email", { email: "someone@example.com" }],
    ["a client ID that is not listed", { common_name: "no.access" }],
    ["both claims", { email: EMAIL, common_name: CLIENT }],
    ["neither claim", {}],
  ])("refuses at /mcp: %s", async (_name, claims) => {
    const { checkAccess } = await loadMcp();
    const token = await signed(MCP_AUD, claims);

    expect((await checkAccess(request(token), "mcp"))?.status).toBe(403);
  });
});
