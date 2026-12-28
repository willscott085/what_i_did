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
// Stands for Access being on and the request carrying no token.
vi.mock("~/config/access", () => ({
  checkAccess: async () => new Response("no token", { status: 403 }),
}));
vi.mock("~/db", () => ({ db: {} }));

async function send(path: string, init?: RequestInit) {
  const response = await server.fetch(
    new Request(`http://app.test${path}`, init),
  );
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
