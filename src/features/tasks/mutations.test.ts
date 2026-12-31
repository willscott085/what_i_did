import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor, act } from "@testing-library/react";
import { vi, describe, it, expect, beforeEach } from "vitest";
import { createElement, type ReactNode } from "react";
import {
  useCompleteTask,
  useCreateTask,
  useDeleteTask,
  useMoveTaskToDate,
  useReorderTasks,
  useReorderTasksInTag,
  useUpdateFullTask,
} from "./mutations";
import {
  fetchBacklogTasksQueryOptions,
  fetchSubtasksQueryOptions,
  fetchTasksByTagQueryOptions,
} from "./queries";
import { Task } from "./types";

vi.mock("./server", () => ({
  completeTask: vi.fn(),
  createTask: vi.fn(),
  deleteTask: vi.fn(),
  moveTaskToDate: vi.fn(),
  reorderTasks: vi.fn(),
  reorderTasksInTag: vi.fn(),
  updateTask: vi.fn(),
}));

import {
  completeTask,
  createTask,
  deleteTask,
  moveTaskToDate,
  reorderTasks,
  reorderTasksInTag,
  updateTask,
} from "./server";

const mockedCompleteTask = vi.mocked(completeTask);
const mockedCreateTask = vi.mocked(createTask);
const mockedDeleteTask = vi.mocked(deleteTask);
const mockedMoveTaskToDate = vi.mocked(moveTaskToDate);
const mockedReorderTasks = vi.mocked(reorderTasks);
const mockedUpdateTask = vi.mocked(updateTask);

function makeFakeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "tsk_1",
    title: "Test task",
    notes: null,
    dateCreated: "2026-01-01T00:00:00Z",
    dateCompleted: null,
    startDate: "2026-04-18",
    userId: "1",
    parentTaskId: null,
    sortOrder: "a0",
    subtaskCount: 0,
    completedSubtaskCount: 0,
    tags: [],
    ...overrides,
  };
}

let queryClient: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: queryClient }, children);
}

function seedBacklog(tasks: Task[]) {
  queryClient.setQueryData(fetchBacklogTasksQueryOptions().queryKey, tasks);
}

function getBacklog(): Task[] | undefined {
  return queryClient.getQueryData<Task[]>(
    fetchBacklogTasksQueryOptions().queryKey,
  );
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { retry: false },
    },
  });
  vi.clearAllMocks();
});

describe("useCompleteTask", () => {
  it("should optimistically mark task as completed in backlog cache", async () => {
    const task = makeFakeTask();
    seedBacklog([task]);
    mockedCompleteTask.mockResolvedValue(undefined as never);

    const { result } = renderHook(() => useCompleteTask(), { wrapper });

    act(() => {
      result.current.mutate({
        taskId: "tsk_1",
        dateCompleted: "2026-04-18T12:00:00Z",
      });
    });

    await waitFor(() => {
      const backlog = getBacklog();
      expect(backlog?.[0]?.dateCompleted).toBe("2026-04-18T12:00:00Z");
    });
  });

  it("should optimistically uncomplete a task", async () => {
    const task = makeFakeTask({ dateCompleted: "2026-04-18T12:00:00Z" });
    seedBacklog([task]);
    mockedCompleteTask.mockResolvedValue(undefined as never);

    const { result } = renderHook(() => useCompleteTask(), { wrapper });

    act(() => {
      result.current.mutate({ taskId: "tsk_1", dateCompleted: null });
    });

    await waitFor(() => {
      const backlog = getBacklog();
      expect(backlog?.[0]?.dateCompleted).toBeNull();
    });
  });

  it("should rollback on error", async () => {
    const task = makeFakeTask();
    seedBacklog([task]);
    mockedCompleteTask.mockRejectedValue(new Error("Server error"));

    const { result } = renderHook(() => useCompleteTask(), { wrapper });

    act(() => {
      result.current.mutate({
        taskId: "tsk_1",
        dateCompleted: "2026-04-18T12:00:00Z",
      });
    });

    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    });

    const backlog = getBacklog();
    expect(backlog?.[0]?.dateCompleted).toBeNull();
  });
});

describe("optimistic updates", () => {
  it("should leave a query that has not loaded without data", async () => {
    const { queryKey } = fetchSubtasksQueryOptions("tsk_1");
    queryClient.getQueryCache().build(queryClient, { queryKey });
    mockedCompleteTask.mockResolvedValue(undefined as never);

    const { result } = renderHook(() => useCompleteTask(), { wrapper });

    act(() => {
      result.current.mutate({ taskId: "tsk_1", dateCompleted: null });
    });

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(queryClient.getQueryData(queryKey)).toBeUndefined();
  });
});

describe("useDeleteTask", () => {
  it("should optimistically remove task from backlog cache", async () => {
    const tasks = [
      makeFakeTask(),
      makeFakeTask({ id: "tsk_2", title: "Other task" }),
    ];
    seedBacklog(tasks);
    mockedDeleteTask.mockResolvedValue(undefined as never);

    const { result } = renderHook(() => useDeleteTask(), { wrapper });

    act(() => {
      result.current.mutate("tsk_1");
    });

    await waitFor(() => {
      const backlog = getBacklog();
      expect(backlog).toHaveLength(1);
      expect(backlog?.[0]?.id).toBe("tsk_2");
    });
  });

  it("should optimistically remove task from byDate cache", async () => {
    const task = makeFakeTask();
    const byDateKey = ["tasks", "byDate", "2026-04-18"] as const;
    queryClient.setQueryData(byDateKey, [task]);
    seedBacklog([task]);
    mockedDeleteTask.mockResolvedValue(undefined as never);

    const { result } = renderHook(() => useDeleteTask(), { wrapper });

    act(() => {
      result.current.mutate("tsk_1");
    });

    await waitFor(() => {
      const byDate = queryClient.getQueryData<Task[]>(byDateKey);
      expect(byDate).toHaveLength(0);
    });
  });

  it("should rollback backlog and byDate caches on error", async () => {
    const task = makeFakeTask();
    const byDateKey = ["tasks", "byDate", "2026-04-18"] as const;
    queryClient.setQueryData(byDateKey, [task]);
    seedBacklog([task]);
    mockedDeleteTask.mockRejectedValue(new Error("Server error"));

    const { result } = renderHook(() => useDeleteTask(), { wrapper });

    act(() => {
      result.current.mutate("tsk_1");
    });

    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    });

    const backlog = getBacklog();
    expect(backlog).toHaveLength(1);
    expect(backlog?.[0]?.id).toBe("tsk_1");

    const byDate = queryClient.getQueryData<Task[]>(byDateKey);
    expect(byDate).toHaveLength(1);
  });
});

describe("useReorderTasksInTag", () => {
  const names = (tagId: string) =>
    queryClient
      .getQueryData(fetchTasksByTagQueryOptions(tagId).queryKey)
      ?.tasks.map((t) => t.id);

  beforeEach(() => {
    const tasks = ["a", "b", "done"].map((id) => makeFakeTask({ id }));
    seedBacklog(tasks);
    for (const tagId of ["home", "work"]) {
      queryClient.setQueryData(fetchTasksByTagQueryOptions(tagId).queryKey, {
        tag: { name: tagId, description: null },
        tasks,
      });
    }
  });

  it("reorders that tag only, and undoes only the order on an error", async () => {
    let fail = () => {};
    vi.mocked(reorderTasksInTag).mockReturnValue(
      new Promise((_, reject) => (fail = () => reject(new Error()))) as never,
    );
    const { result } = renderHook(() => useReorderTasksInTag("work"), {
      wrapper,
    });

    act(() => result.current.mutate(["b", "a"]));
    await waitFor(() => expect(names("work")).toEqual(["b", "a", "done"]));
    expect(names("home")).toEqual(["a", "b", "done"]);
    expect(getBacklog()?.map((t) => t.id)).toEqual(["a", "b", "done"]);
    expect(reorderTasksInTag).toHaveBeenCalledWith({
      data: { tagId: "work", taskIds: ["b", "a"] },
    });

    // Deleted while the new order is being saved.
    for (const tagId of ["home", "work"]) {
      queryClient.setQueryData(
        fetchTasksByTagQueryOptions(tagId).queryKey,
        (data) =>
          data && { ...data, tasks: data.tasks.filter((t) => t.id !== "done") },
      );
    }
    seedBacklog([]);

    act(() => fail());
    await waitFor(() => expect(names("work")).toEqual(["a", "b"]));
    expect(names("home")).toEqual(["a", "b"]);
    expect(getBacklog()).toEqual([]);
  });

  it("is not changed by an order made in another list", async () => {
    mockedReorderTasks.mockReturnValue(new Promise(() => {}) as never);
    const { result } = renderHook(() => useReorderTasks(), { wrapper });

    act(() => result.current.mutate(["b", "a"]));

    await waitFor(() => expect(getBacklog()?.[0].id).toBe("b"));
    expect(names("work")).toEqual(["a", "b", "done"]);
  });
});

describe("useReorderTasks", () => {
  it("should optimistically reorder tasks in backlog cache", async () => {
    const tasks = [
      makeFakeTask({ id: "tsk_1", sortOrder: "a0" }),
      makeFakeTask({ id: "tsk_2", sortOrder: "a1" }),
      makeFakeTask({ id: "tsk_3", sortOrder: "a2" }),
    ];
    seedBacklog(tasks);
    mockedReorderTasks.mockResolvedValue(undefined as never);

    const { result } = renderHook(
      () => useReorderTasks({ onError: () => {} }),
      { wrapper },
    );

    act(() => {
      result.current.mutate(["tsk_3", "tsk_1", "tsk_2"]);
    });

    await waitFor(() => {
      const backlog = getBacklog();
      expect(backlog?.map((t) => t.id)).toEqual(["tsk_3", "tsk_1", "tsk_2"]);
      // sortOrder should be string fractional keys in correct order
      const keys = backlog?.map((t) => t.sortOrder) ?? [];
      expect(keys[0] < keys[1]).toBe(true);
      expect(keys[1] < keys[2]).toBe(true);
    });
  });

  it("should rollback on error", async () => {
    const tasks = [
      makeFakeTask({ id: "tsk_1", sortOrder: "a0" }),
      makeFakeTask({ id: "tsk_2", sortOrder: "a1" }),
    ];
    seedBacklog(tasks);
    mockedReorderTasks.mockRejectedValue(new Error("Server error"));

    const onError = vi.fn();
    const { result } = renderHook(() => useReorderTasks({ onError }), {
      wrapper,
    });

    act(() => {
      result.current.mutate(["tsk_2", "tsk_1"]);
    });

    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    });

    const backlog = getBacklog();
    expect(backlog?.map((t) => t.id)).toEqual(["tsk_1", "tsk_2"]);
    expect(onError).toHaveBeenCalled();
  });
});

describe("useUpdateFullTask", () => {
  it("should optimistically update task fields in backlog cache", async () => {
    const task = makeFakeTask();
    seedBacklog([task]);
    mockedUpdateTask.mockResolvedValue(undefined as never);

    const { result } = renderHook(() => useUpdateFullTask(), { wrapper });

    act(() => {
      result.current.mutate({
        id: "tsk_1",
        title: "Updated title",
        notes: "Some notes",
      });
    });

    await waitFor(() => {
      const backlog = getBacklog();
      expect(backlog?.[0]?.title).toBe("Updated title");
      expect(backlog?.[0]?.notes).toBe("Some notes");
    });
  });

  it("should preserve existing tags during optimistic update", async () => {
    const task = makeFakeTask({
      tags: [{ id: "tag_1", name: "Important" }],
    });
    seedBacklog([task]);
    mockedUpdateTask.mockResolvedValue(undefined as never);

    const { result } = renderHook(() => useUpdateFullTask(), { wrapper });

    act(() => {
      result.current.mutate({ id: "tsk_1", title: "New title" });
    });

    await waitFor(() => {
      const backlog = getBacklog();
      expect(backlog?.[0]?.tags).toEqual([{ id: "tag_1", name: "Important" }]);
    });
  });

  it("should rollback on error", async () => {
    const task = makeFakeTask({ title: "Original" });
    seedBacklog([task]);
    mockedUpdateTask.mockRejectedValue(new Error("Server error"));

    const { result } = renderHook(() => useUpdateFullTask(), { wrapper });

    act(() => {
      result.current.mutate({ id: "tsk_1", title: "Changed" });
    });

    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    });

    const backlog = getBacklog();
    expect(backlog?.[0]?.title).toBe("Original");
  });
});

describe("useCreateTask", () => {
  it("should call createTask and invalidate queries on settle", async () => {
    mockedCreateTask.mockResolvedValue(undefined as never);
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHook(() => useCreateTask(), { wrapper });

    act(() => {
      result.current.mutate({ title: "New task" });
    });

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockedCreateTask).toHaveBeenCalledWith({
      data: { title: "New task" },
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["tasks"],
    });
  });

  it("should pass optional fields through to server", async () => {
    mockedCreateTask.mockResolvedValue(undefined as never);

    const { result } = renderHook(() => useCreateTask(), { wrapper });

    act(() => {
      result.current.mutate({
        title: "Tagged task",
        notes: "Some notes",
        startDate: "2026-05-01",
        tagIds: ["tag_1", "tag_2"],
      });
    });

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockedCreateTask).toHaveBeenCalledWith({
      data: {
        title: "Tagged task",
        notes: "Some notes",
        startDate: "2026-05-01",
        tagIds: ["tag_1", "tag_2"],
      },
    });
  });
});

describe("useMoveTaskToDate", () => {
  it("should optimistically move an incomplete task to a new date", async () => {
    const task = makeFakeTask({ id: "tsk_1", startDate: "2026-05-10" });
    const sourceKey = ["tasks", "byDate", "2026-05-10"] as const;
    const targetKey = ["tasks", "byDate", "2026-05-12"] as const;
    queryClient.setQueryData(sourceKey, [task]);
    queryClient.setQueryData(targetKey, []);
    seedBacklog([task]);
    mockedMoveTaskToDate.mockResolvedValue(undefined as never);

    const { result } = renderHook(() => useMoveTaskToDate(), { wrapper });

    act(() => {
      result.current.mutate({ taskId: "tsk_1", date: "2026-05-12" });
    });

    await waitFor(() => {
      const source = queryClient.getQueryData<Task[]>(sourceKey);
      expect(source).toHaveLength(0);
      const target = queryClient.getQueryData<Task[]>(targetKey);
      expect(target).toHaveLength(1);
      expect(target?.[0]?.startDate).toBe("2026-05-12");
      expect(target?.[0]?.dateCompleted).toBeNull();
    });
  });

  it("should move a completed task and update dateCompleted", async () => {
    const task = makeFakeTask({
      id: "tsk_1",
      startDate: "2026-05-10",
      dateCompleted: "2026-05-10T14:30:00Z",
    });
    const sourceKey = ["tasks", "byDate", "2026-05-10"] as const;
    const targetKey = ["tasks", "byDate", "2026-05-08"] as const;
    queryClient.setQueryData(sourceKey, [task]);
    queryClient.setQueryData(targetKey, []);
    seedBacklog([]);
    mockedMoveTaskToDate.mockResolvedValue(undefined as never);

    const { result } = renderHook(() => useMoveTaskToDate(), { wrapper });

    act(() => {
      result.current.mutate({
        taskId: "tsk_1",
        date: "2026-05-08",
        dateCompleted: "2026-05-08T00:00:00.000Z",
      });
    });

    await waitFor(() => {
      const target = queryClient.getQueryData<Task[]>(targetKey);
      expect(target).toHaveLength(1);
      expect(target?.[0]?.dateCompleted).toBe("2026-05-08T00:00:00.000Z");
      expect(target?.[0]?.startDate).toBe("2026-05-08");
    });
  });

  it("should uncomplete a completed task when moved to a future date", async () => {
    const task = makeFakeTask({
      id: "tsk_1",
      startDate: "2026-05-10",
      dateCompleted: "2026-05-10T14:30:00Z",
    });
    const sourceKey = ["tasks", "byDate", "2026-05-10"] as const;
    const targetKey = ["tasks", "byDate", "2026-05-20"] as const;
    queryClient.setQueryData(sourceKey, [task]);
    queryClient.setQueryData(targetKey, []);
    seedBacklog([]);
    mockedMoveTaskToDate.mockResolvedValue(undefined as never);

    const { result } = renderHook(() => useMoveTaskToDate(), { wrapper });

    act(() => {
      result.current.mutate({
        taskId: "tsk_1",
        date: "2026-05-20",
        dateCompleted: null,
      });
    });

    await waitFor(() => {
      const target = queryClient.getQueryData<Task[]>(targetKey);
      expect(target).toHaveLength(1);
      expect(target?.[0]?.dateCompleted).toBeNull();
      expect(target?.[0]?.startDate).toBe("2026-05-20");
    });
  });

  it("should rollback all caches on error", async () => {
    const task = makeFakeTask({ id: "tsk_1", startDate: "2026-05-10" });
    const sourceKey = ["tasks", "byDate", "2026-05-10"] as const;
    const targetKey = ["tasks", "byDate", "2026-05-12"] as const;
    queryClient.setQueryData(sourceKey, [task]);
    queryClient.setQueryData(targetKey, []);
    seedBacklog([task]);
    mockedMoveTaskToDate.mockRejectedValue(new Error("Server error"));

    const { result } = renderHook(() => useMoveTaskToDate(), { wrapper });

    act(() => {
      result.current.mutate({ taskId: "tsk_1", date: "2026-05-12" });
    });

    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    });

    const source = queryClient.getQueryData<Task[]>(sourceKey);
    expect(source).toHaveLength(1);
    expect(source?.[0]?.id).toBe("tsk_1");

    const target = queryClient.getQueryData<Task[]>(targetKey);
    expect(target).toHaveLength(0);
  });
});
