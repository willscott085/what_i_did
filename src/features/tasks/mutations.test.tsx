import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { format } from "date-fns";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { useMoveTaskToDate } from "./mutations";
import { moveTaskToDate } from "./server";

vi.mock("./server", () => ({ moveTaskToDate: vi.fn() }));

it("moves a completed task to an instant on that date in the browser's zone", async () => {
  const client = new QueryClient();
  client.setQueryData(
    ["tasks", "byDate", "2026-01-05"],
    [{ id: "tsk", dateCompleted: "2026-01-05T16:00:00.000Z" }],
  );
  const { result } = renderHook(() => useMoveTaskToDate(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });

  result.current.mutate({ taskId: "tsk", date: "2026-01-02" });

  await waitFor(() => expect(moveTaskToDate).toHaveBeenCalled());
  const sent = new Date(
    vi.mocked(moveTaskToDate).mock.calls[0][0].data.dateCompleted!,
  );
  expect(format(sent, "yyyy-MM-dd HH:mm")).toBe("2026-01-02 12:00");
});
