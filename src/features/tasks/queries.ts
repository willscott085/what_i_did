import { queryOptions } from "@tanstack/react-query";
import { tasksQueryKeys } from "./consts";
import {
  fetchBacklogTasks,
  fetchSubtasks,
  fetchTasksByTag,
  fetchTasksForDate,
  fetchTaskWithRelations,
} from "./server";

export const fetchTaskQueryOptions = (taskId: string) =>
  queryOptions({
    queryKey: tasksQueryKeys.byId(taskId),
    queryFn: () =>
      fetchTaskWithRelations({
        data: { taskId },
      }),
  });

export const fetchSubtasksQueryOptions = (parentTaskId: string) =>
  queryOptions({
    queryKey: tasksQueryKeys.subtasks(parentTaskId),
    queryFn: () =>
      fetchSubtasks({
        data: { parentTaskId },
      }),
  });

export const fetchTasksForDateQueryOptions = (date: string) =>
  queryOptions({
    queryKey: tasksQueryKeys.byDate(date),
    queryFn: () => fetchTasksForDate({ data: { date } }),
  });

export const fetchBacklogTasksQueryOptions = () =>
  queryOptions({
    queryKey: [...tasksQueryKeys.backlog],
    queryFn: () => fetchBacklogTasks(),
  });

export const fetchTasksByTagQueryOptions = (tagId: string) =>
  queryOptions({
    queryKey: tasksQueryKeys.byTag(tagId),
    queryFn: () => fetchTasksByTag({ data: { tagId } }),
  });
