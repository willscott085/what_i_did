import {
  mutationOptions,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { format } from "date-fns";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import { DEFAULT_USER_ID, tasksQueryKeys } from "./consts";
import { fetchInboxTasksQueryOptions } from "./queries";
import {
  completeTask,
  createTask,
  deleteTask,
  moveTaskToDate,
  reorderTasks,
  updateTask,
} from "./server";
import { CreateTaskInput, Task, UpdateTaskInput } from "./types";

interface UseReorderTasksProps {
  onError?: () => void;
  queryKey?: readonly unknown[];
}
export const useReorderTasks = ({
  onError,
  queryKey: customQueryKey,
}: UseReorderTasksProps) => {
  const queryClient = useQueryClient();
  const queryKey = customQueryKey ?? fetchInboxTasksQueryOptions().queryKey;

  return useMutation({
    mutationFn: (taskIds: string[]) =>
      reorderTasks({ data: { taskIds, userId: DEFAULT_USER_ID } }),
    onMutate: async (taskIds: string[]) => {
      await queryClient.cancelQueries({ queryKey });

      const prev = queryClient.getQueryData<Task[]>(queryKey);

      if (prev) {
        const tasksById = new Map(prev.map((t) => [t.id, t]));
        const newKeys = generateNKeysBetween(null, null, taskIds.length);
        const reordered = taskIds
          .map((id, i) => {
            const task = tasksById.get(id);
            return task ? { ...task, sortOrder: newKeys[i] } : undefined;
          })
          .filter((t): t is Task => t !== undefined);

        // Preserve tasks not in the reorder set (e.g. completed tasks)
        const reorderedIds = new Set(taskIds);
        const untouched = prev.filter((t) => !reorderedIds.has(t.id));
        queryClient.setQueryData<Task[]>(queryKey, [
          ...reordered,
          ...untouched,
        ]);
      }

      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) {
        queryClient.setQueryData(queryKey, ctx.prev);
      }
      onError?.();
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: tasksQueryKeys.all });
    },
  });
};

interface useUpdateTaskMutationOptionsProps {
  onError?: () => void;
}
export const useUpdateTaskMutationOptions = (
  props: useUpdateTaskMutationOptionsProps,
) => {
  const queryClient = useQueryClient();
  const inboxKey = fetchInboxTasksQueryOptions().queryKey;

  return mutationOptions({
    mutationFn: (
      task: Pick<Task, "id" | "title" | "notes" | "dateCompleted" | "userId">,
    ) => {
      return updateTask({ data: task });
    },
    onMutate: async (task) => {
      await queryClient.cancelQueries({
        queryKey: tasksQueryKeys.all,
      });

      const prev = queryClient.getQueryData<Task[]>(inboxKey);

      if (prev) {
        queryClient.setQueryData<Task[]>(
          inboxKey,
          prev.map((t) => (t.id === task.id ? { ...t, ...task } : t)),
        );
      }

      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) {
        queryClient.setQueryData(inboxKey, ctx.prev);
      }
      props.onError?.();
    },
    onSettled: () => {
      queryClient.invalidateQueries({
        queryKey: tasksQueryKeys.all,
      });
    },
  });
};

export const useCreateTask = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: CreateTaskInput) =>
      createTask({ data: { ...input, userId: DEFAULT_USER_ID } }),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: tasksQueryKeys.all });
    },
  });
};

export const useUpdateFullTask = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: UpdateTaskInput) =>
      updateTask({ data: { ...input, userId: DEFAULT_USER_ID } }),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: tasksQueryKeys.all });

      const inboxKey = fetchInboxTasksQueryOptions().queryKey;
      const prev = queryClient.getQueryData<Task[]>(inboxKey);

      if (prev) {
        queryClient.setQueryData<Task[]>(
          inboxKey,
          prev.map((t) =>
            t.id === input.id
              ? {
                  ...t,
                  ...input,
                  tags: t.tags,
                }
              : t,
          ),
        );
      }

      return { prev, inboxKey };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) {
        queryClient.setQueryData(ctx.inboxKey, ctx.prev);
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: tasksQueryKeys.all });
    },
  });
};

export const useMoveTaskToDate = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      taskId,
      date,
      dateCompleted,
    }: {
      taskId: string;
      date: string | null;
      dateCompleted?: string | null;
    }) =>
      moveTaskToDate({
        data: { taskId, date, userId: DEFAULT_USER_ID, dateCompleted },
      }),
    onMutate: async (vars) => {
      let { dateCompleted } = vars;
      const { taskId, date } = vars;
      await queryClient.cancelQueries({ queryKey: tasksQueryKeys.all });

      // Snapshot all affected caches for rollback
      const inboxKey = fetchInboxTasksQueryOptions().queryKey;
      const prevInbox = queryClient.getQueryData<Task[]>(inboxKey);
      const prevByDate: { key: readonly unknown[]; data: Task[] }[] = [];
      queryClient
        .getQueriesData<Task[]>({ queryKey: ["tasks", "byDate"] })
        .forEach(([key, data]) => {
          if (data) prevByDate.push({ key, data });
        });

      // Find the task in any cache
      let movedTask: Task | undefined;
      if (prevInbox) {
        movedTask = prevInbox.find((t) => t.id === taskId);
      }
      if (!movedTask) {
        for (const { data } of prevByDate) {
          movedTask = data.find((t) => t.id === taskId);
          if (movedTask) break;
        }
      }

      // Auto-detect dateCompleted when caller doesn't specify it
      if (movedTask?.dateCompleted && dateCompleted === undefined && date) {
        const today = format(new Date(), "yyyy-MM-dd");
        if (date > today) {
          dateCompleted = null;
        } else {
          // Noon in the browser's zone, which is always on that date.
          dateCompleted = new Date(`${date}T12:00:00`).toISOString();
        }
        // Update the server call payload
        vars.dateCompleted = dateCompleted;
      }

      if (movedTask) {
        // Remove from source caches
        if (prevInbox) {
          queryClient.setQueryData<Task[]>(
            inboxKey,
            prevInbox.filter((t) => t.id !== taskId),
          );
        }
        for (const { key, data } of prevByDate) {
          queryClient.setQueryData<Task[]>(
            key,
            data.filter((t) => t.id !== taskId),
          );
        }

        // Add to target date cache (if it exists)
        if (date) {
          const targetKey = ["tasks", "byDate", date] as const;
          const targetData = queryClient.getQueryData<Task[]>(targetKey);
          if (targetData) {
            // Generate a key after the last incomplete task on the target date
            const incompleteTasks = targetData.filter((t) => !t.dateCompleted);
            const lastKey =
              incompleteTasks.length > 0
                ? incompleteTasks[incompleteTasks.length - 1].sortOrder
                : null;
            const newKey = generateKeyBetween(lastKey, null);

            queryClient.setQueryData<Task[]>(targetKey, [
              ...targetData,
              {
                ...movedTask,
                startDate: date,
                sortOrder: newKey,
                ...(dateCompleted !== undefined ? { dateCompleted } : {}),
              },
            ]);
          }
        }
      }

      return { prevInbox, inboxKey, prevByDate };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prevInbox) {
        queryClient.setQueryData(ctx.inboxKey, ctx.prevInbox);
      }
      ctx?.prevByDate.forEach(({ key, data }) => {
        queryClient.setQueryData(key, data);
      });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: tasksQueryKeys.all });
    },
  });
};

export const useDeleteTask = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (taskId: string) =>
      deleteTask({ data: { taskId, userId: DEFAULT_USER_ID } }),
    onMutate: async (taskId) => {
      await queryClient.cancelQueries({ queryKey: tasksQueryKeys.all });

      const inboxKey = fetchInboxTasksQueryOptions().queryKey;
      const prevInbox = queryClient.getQueryData<Task[]>(inboxKey);

      if (prevInbox) {
        queryClient.setQueryData<Task[]>(
          inboxKey,
          prevInbox.filter((t) => t.id !== taskId),
        );
      }

      // Also optimistically remove from any cached byDate queries
      const prevByDate: { key: readonly unknown[]; data: Task[] }[] = [];
      queryClient
        .getQueriesData<Task[]>({ queryKey: ["tasks", "byDate"] })
        .forEach(([key, data]) => {
          if (data) {
            prevByDate.push({ key, data });
            queryClient.setQueryData<Task[]>(
              key,
              data.filter((t) => t.id !== taskId),
            );
          }
        });

      return { prevInbox, inboxKey, prevByDate };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prevInbox) {
        queryClient.setQueryData(ctx.inboxKey, ctx.prevInbox);
      }
      ctx?.prevByDate.forEach(({ key, data }) => {
        queryClient.setQueryData(key, data);
      });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: tasksQueryKeys.all });
    },
  });
};

export const useCompleteTask = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      taskId,
      dateCompleted,
    }: {
      taskId: string;
      dateCompleted: string | null;
    }) =>
      completeTask({
        data: { taskId, dateCompleted, userId: DEFAULT_USER_ID },
      }),
    onMutate: async ({ taskId, dateCompleted }) => {
      await queryClient.cancelQueries({ queryKey: tasksQueryKeys.all });

      // Update every cached task list in place \u2014 don't re-sort. Keeping the
      // row in its current slot avoids the clicked checkbox detaching from
      // the DOM mid-interaction when onSettled triggers a refetch.
      const snapshots: Array<[readonly unknown[], Task[]]> = [];
      const caches = queryClient.getQueriesData<Task[]>({
        queryKey: tasksQueryKeys.all,
      });
      for (const [key, list] of caches) {
        if (!Array.isArray(list)) continue;
        snapshots.push([key, list]);
        queryClient.setQueryData<Task[]>(
          key,
          list.map((t) => (t.id === taskId ? { ...t, dateCompleted } : t)),
        );
      }

      return { snapshots };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.snapshots) {
        for (const [key, list] of ctx.snapshots) {
          queryClient.setQueryData(key, list);
        }
      }
    },
    onSettled: () => {
      // Invalidate all task queries
      queryClient.invalidateQueries({ queryKey: tasksQueryKeys.all });
    },
  });
};
