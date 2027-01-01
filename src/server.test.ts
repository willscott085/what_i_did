// @vitest-environment node
import server from "./server";

const app = vi.hoisted(() => vi.fn(() => new Response("app")));

vi.mock("@tanstack/react-start/server-entry", () => ({
  default: { fetch: app },
  createServerEntry: <T>(entry: T) => entry,
}));
vi.mock("~/config/health", () => ({
  healthResponse: () => new Response("health"),
  schedulerHealthResponse: () => new Response("scheduler"),
}));
// Stands for Access and MCP being on and the request carrying no token.
vi.mock("~/config/access", () => ({
  checkAccess: async (_request: Request, target: string) =>
    new Response(target === "app" ? "no token" : `no ${target} token`, {
      status: 403,
    }),
  isMcpOn: () => true,
}));
vi.mock("~/db", () => ({ db: {} }));

async function send(path: string, init?: RequestInit) {
  const response = await server.fetch(
    new Request(`http://app.test${path}`, init),
  );
  expect(response.headers.get("content-security-policy")).toBe(
    "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; img-src 'self' data:",
  );
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("referrer-policy")).toBe("same-origin");
  return response.text();
}

it.each([
  ["/healthz", "health"],
  ["/healthz?x=1", "health"],
  ["/healthz/scheduler", "scheduler"],
  ["/", "no token"],
  ["/healthz/", "no token"],
  ["/healthz/other", "no token"],
  ["/HEALTHZ", "no token"],
  ["/%68ealthz", "no token"],
  ["/healthz/../_serverFn/abc", "no token"],
  ["/_serverFn/abc?path=/healthz", "no token"],
])("GET %s", async (path, body) => {
  expect(await send(path)).toBe(body);
  expect(app).not.toHaveBeenCalled();
});

it("refuses a cross-origin write before checking the token", async () => {
  const body = await send("/_serverFn/abc", {
    method: "POST",
    headers: { "sec-fetch-site": "cross-site" },
  });

  expect(body).toBe("Cross-origin request refused");
  expect(app).not.toHaveBeenCalled();
});

it.each(["GET", "HEAD", "POST"])(
  "refuses a cross-origin %s of a server function",
  async (method) => {
    const response = await server.fetch(
      new Request("http://app.test/_serverFn/abc", {
        method,
        headers: { "sec-fetch-site": "cross-site" },
      }),
    );

    expect(response.status).toBe(403);
    expect(await response.text()).toBe("Cross-origin request refused");
  },
);

it.each(["/mcp", "/mcp?x=1", "/x/../mcp"])(
  "asks for the MCP audience: %s",
  async (path) => {
    expect(await send(path)).toBe("no mcp token");
    expect(app).not.toHaveBeenCalled();
  },
);

it.each([
  "/mcp/",
  "/mcp/x",
  "/MCP",
  "/%6Dcp",
  "//mcp",
  "/mcp/../_serverFn/abc",
  "/mcp%2F..%2F_serverFn/abc",
  "/_serverFn/abc?path=/mcp",
])("asks for the main audience: %s", async (path) => {
  expect(await send(path)).toBe("no token");
  expect(app).not.toHaveBeenCalled();
});

it("refuses a cross-site POST to /mcp", async () => {
  const body = await send("/mcp", {
    method: "POST",
    headers: { "sec-fetch-site": "cross-site" },
  });

  expect(body).toBe("Cross-origin request refused");
});

describe("with MCP off", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    ["the dev server's flag unset and Access off", false, ""],
    ["the dev server and Access on", true, "team.cloudflareaccess.com"],
  ])("/mcp is an ordinary path: %s", async (_name, dev, domain) => {
    const handleMcp = vi.fn();
    const targets: unknown[] = [];
    vi.resetModules();
    vi.stubEnv("DEV", dev);
    vi.stubEnv("CF_ACCESS_TEAM_DOMAIN", domain);
    vi.stubEnv("CF_ACCESS_AUD", domain && "a".repeat(64));
    vi.stubEnv("CF_ACCESS_EMAIL", domain && "owner@example.com");
    vi.stubEnv("CF_ACCESS_MCP_AUD", "");
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.doMock("~/features/mcp/handler", () => ({ handleMcp }));
    vi.doMock("~/config/access", async () => {
      const actual =
        await vi.importActual<typeof import("~/config/access")>(
          "~/config/access",
        );
      return {
        ...actual,
        checkAccess: (request: Request, target: "app" | "mcp") => {
          targets.push(target);
          return actual.checkAccess(request, target);
        },
      };
    });
    const { default: entry } = await import("./server");

    const response = await entry.fetch(new Request("http://app.test/mcp"));

    expect(targets).toEqual(["app"]);
    // With Access on, the request has no token.
    expect(response.status).toBe(domain ? 403 : 200);
    expect(handleMcp).not.toHaveBeenCalled();
  });
});
