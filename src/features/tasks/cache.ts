import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { tasksQueryKeys } from "./consts";
import type { Task, TaskWithRelations } from "./types";

// A day, backlog or subtask list, a tag view, or a single task.
type TaskCache = Task[] | { tasks: Task[] } | TaskWithRelations | null;

type UpdateList = (tasks: Task[], key: QueryKey) => Task[];

function mapCache(data: TaskCache, key: QueryKey, update: UpdateList) {
  if (!data) return data;
  if (Array.isArray(data)) return update(data, key);
  if ("tasks" in data) return { ...data, tasks: update(data.tasks, key) };

  const [task] = update([data], key);
  return { ...(task ?? data), subtasks: update(data.subtasks, key) };
}

/**
 * Apply an optimistic change to every cached copy of a task, whatever screen
 * cached it. Returns the rollback.
 */
export async function optimisticTaskUpdate(
  queryClient: QueryClient,
  update: UpdateList,
) {
  await queryClient.cancelQueries({ queryKey: tasksQueryKeys.all });

  // A query that has not loaded must stay without data.
  const snapshot = queryClient
    .getQueriesData<TaskCache>({ queryKey: tasksQueryKeys.all })
    .filter((entry): entry is [QueryKey, TaskCache] => entry[1] !== undefined);
  for (const [key, data] of snapshot) {
    queryClient.setQueryData(key, mapCache(data, key, update));
  }

  return () => {
    for (const [key, data] of snapshot) queryClient.setQueryData(key, data);
  };
}

/** A cached copy of a task, preferring what is on screen and newest. */
export function findCachedTask(queryClient: QueryClient, taskId: string) {
  const queries = queryClient
    .getQueryCache()
    .findAll({ queryKey: tasksQueryKeys.all })
    .sort(
      (a, b) =>
        Number(b.isActive()) - Number(a.isActive()) ||
        b.state.dataUpdatedAt - a.state.dataUpdatedAt,
    );

  let found: Task | undefined;
  for (const { queryKey, state } of queries) {
    mapCache(state.data as TaskCache, queryKey, (list) => {
      found ??= list.find((t) => t.id === taskId);
      return list;
    });
    if (found) return found;
  }
}

export function patchTask(list: Task[], id: string, patch: Partial<Task>) {
  return list.map((t) => (t.id === id ? { ...t, ...patch } : t));
}

/** Patch a task's date, adding or removing it from day lists and the backlog. */
export function relocateTask(list: Task[], key: QueryKey, task: Task) {
  const [, scope, date] = key;
  const isDateList = scope === "byDate" || scope === "backlog";

  if (isDateList && task.startDate !== (scope === "byDate" ? date : null)) {
    return list.filter((t) => t.id !== task.id);
  }

  if (list.some((t) => t.id === task.id)) {
    const { startDate, dateCompleted, sortOrder } = task;
    return patchTask(list, task.id, { startDate, dateCompleted, sortOrder });
  }

  return isDateList && !task.parentTaskId ? [...list, task] : list;
}
