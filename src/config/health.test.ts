// @vitest-environment node
import { db } from "~/db";
import { hasRecentTick } from "~/features/schedules/scheduler";
import { healthResponse, schedulerHealthResponse } from "./health";

vi.mock("~/db", () => ({ db: { execute: vi.fn() } }));
vi.mock("~/features/schedules/scheduler", () => ({ hasRecentTick: vi.fn() }));

const execute = vi.mocked(db.execute);

async function expectStatus(response: Response, status: 200 | 503) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.text()).toBe(status === 200 ? "ok" : "unavailable");
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.each([
  ["answers", () => Promise.resolve([]), 200],
  ["fails", () => Promise.reject(new Error("password=secret")), 503],
] as const)("database %s", async (_name, query, status) => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  execute.mockImplementation(query as never);

  await expectStatus(await healthResponse(), status);
});

it("gives up on a database that hangs", async () => {
  vi.useFakeTimers();
  execute.mockImplementation((() => new Promise(() => {})) as never);

  const response = healthResponse();
  await vi.advanceTimersByTimeAsync(3000);

  await expectStatus(await response, 503);
});

it.each([
  [true, 200],
  [false, 503],
] as const)("scheduler ticked recently: %s", async (recent, status) => {
  vi.mocked(hasRecentTick).mockReturnValue(recent);

  await expectStatus(schedulerHealthResponse(), status);
});
