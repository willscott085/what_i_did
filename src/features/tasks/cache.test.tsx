import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tasksQueryKeys } from "./consts";
import {
  useCompleteTask,
  useDeleteTask,
  useUpdateFullTask,
} from "./mutations";
import { completeTask, deleteTask, updateTask } from "./server";
import type { Task } from "./types";

vi.mock("./server", () => ({
  completeTask: vi.fn(),
  deleteTask: vi.fn(),
  updateTask: vi.fn(),
}));

function makeTask(id: string, values: Partial<Task> = {}): Task {
  return {
    id,
    title: id,
    notes: null,
    startDate: "2026-06-01",
    dateCreated: "2026-01-01T00:00:00.000Z",
    dateCompleted: null,
    userId: "1",
    parentTaskId: null,
    sortOrder: "a0",
    subtaskCount: 0,
    completedSubtaskCount: 0,
    tags: [],
    ...values,
  };
}

const task = makeTask("tsk");
const other = makeTask("oth");
const sub = makeTask("sub", { parentTaskId: "tsk", startDate: null });

const keys = {
  day: tasksQueryKeys.byDate("2026-06-01"),
  nextDay: tasksQueryKeys.byDate("2026-06-02"),
  backlog: tasksQueryKeys.backlog,
  tag: tasksQueryKeys.byTag("tag"),
  detail: tasksQueryKeys.byId("tsk"),
  subtasks: tasksQueryKeys.subtasks("tsk"),
};

const seed = {
  day: [task, other],
  nextDay: [] as Task[],
  backlog: [makeTask("bck", { startDate: null })],
  tag: { tag: { name: "Home", description: null }, tasks: [task, other] },
  detail: { ...task, subtasks: [sub] },
  subtasks: [sub],
};

let client: QueryClient;

const read = () =>
  Object.fromEntries(
    Object.entries(keys).map(([name, key]) => [
      name,
      client.getQueryData(key),
    ]),
  ) as typeof seed;

function run<T>(hook: () => T) {
  return renderHook(hook, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  }).result;
}

/** A write that stays in flight until the test fails it. */
function inFlight(write: (...args: never[]) => unknown) {
  let fail!: () => void;
  vi.mocked(write).mockReturnValue(
    new Promise((_, reject) => (fail = () => reject(new Error("no")))) as never,
  );
  return () => fail();
}

beforeEach(() => {
  vi.clearAllMocks();
  client = new QueryClient();
  for (const [name, key] of Object.entries(keys)) {
    client.setQueryData(key, seed[name as keyof typeof seed]);
  }
});

describe("optimistic task changes reach every cached shape", () => {
  it("completes a task, then rolls back", async () => {
    const fail = inFlight(completeTask);
    const done = "2026-06-01T12:00:00.000Z";
    const result = run(useCompleteTask);

    result.current.mutate({ taskId: "tsk", dateCompleted: done });

    await waitFor(() => expect(read().day[0].dateCompleted).toBe(done));
    expect(read().tag.tasks[0].dateCompleted).toBe(done);
    expect(read().tag.tag).toEqual(seed.tag.tag);
    expect(read().detail.dateCompleted).toBe(done);
    expect(read().detail.subtasks).toEqual([sub]);
    expect(read().day[1]).toEqual(other);

    fail();
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(read()).toEqual(seed);
  });

  it("completes a subtask in the task and the subtask list", async () => {
    inFlight(completeTask);
    const done = "2026-06-01T12:00:00.000Z";

    run(useCompleteTask).current.mutate({
      taskId: "sub",
      dateCompleted: done,
    });

    await waitFor(() => expect(read().subtasks[0].dateCompleted).toBe(done));
    expect(read().detail.subtasks[0].dateCompleted).toBe(done);
    expect(read().detail.dateCompleted).toBeNull();
  });

  it("deletes a task from every list, then rolls back", async () => {
    const fail = inFlight(deleteTask);
    const result = run(useDeleteTask);

    result.current.mutate("tsk");

    await waitFor(() => expect(read().day).toEqual([other]));
    expect(read().tag).toEqual({ tag: seed.tag.tag, tasks: [other] });

    fail();
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(read()).toEqual(seed);
  });

  it.each([
    ["another day", "2026-06-02", "nextDay"],
    ["the backlog", null, "backlog"],
  ] as const)(
    "moves a task edited to %s, then rolls back",
    async (_name, startDate, target) => {
      const fail = inFlight(updateTask);
      const result = run(useUpdateFullTask);

      result.current.mutate({ id: "tsk", startDate, title: "Renamed" });

      await waitFor(() => expect(read().day).toEqual([other]));
      expect(read()[target]).toContainEqual(
        expect.objectContaining({ id: "tsk", title: "Renamed", startDate }),
      );
      expect(read().tag.tasks[0]).toMatchObject({
        title: "Renamed",
        startDate,
      });
      expect(read().detail).toMatchObject({ title: "Renamed", startDate });

      fail();
      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(read()).toEqual(seed);
    },
  );
});
