// @vitest-environment node
import { sendPendingDeliveries } from "./deliveries";
import { hasRecentTick, startScheduler, stopScheduler } from "./scheduler";

vi.mock("~/db", () => ({
  db: {
    select: () => ({
      from: () => ({ innerJoin: () => ({ where: () => [] }) }),
    }),
  },
}));
vi.mock("./deliveries", () => ({ sendPendingDeliveries: vi.fn() }));
vi.mock("./fire-impl", () => ({ fireScheduleImpl: vi.fn() }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(async () => {
  await stopScheduler();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("counts only successful ticks as recent, and logs when stale", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(sendPendingDeliveries).mockRejectedValue(new Error("down"));
  startScheduler();
  await vi.advanceTimersByTimeAsync(3 * 60_000);

  expect(hasRecentTick()).toBe(false);
  expect(error).toHaveBeenCalledWith(expect.stringContaining("Stale"));

  vi.mocked(sendPendingDeliveries).mockResolvedValue();
  await vi.advanceTimersByTimeAsync(30_000);

  expect(hasRecentTick()).toBe(true);
});
