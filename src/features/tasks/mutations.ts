import { useMutation, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import {
  findCachedTask,
  optimisticTaskUpdate,
  patchTask,
  relocateTask,
} from "./cache";
import { DEFAULT_USER_ID, tasksQueryKeys } from "./consts";
import {
  completeTask,
  createTask,
  deleteTask,
  moveTaskToDate,
  reorderTasks,
  updateTask,
} from "./server";
import { CreateTaskInput, UpdateTaskInput } from "./types";

export const useReorderTasks = ({ onError }: { onError?: () => void } = {}) => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (taskIds: string[]) =>
      reorderTasks({ data: { taskIds, userId: DEFAULT_USER_ID } }),
    onMutate: async (taskIds: string[]) => {
      const newKeys = generateNKeysBetween(null, null, taskIds.length);
      const reorderedIds = new Set(taskIds);

      const rollback = await optimisticTaskUpdate(queryClient, (list) => {
        const tasksById = new Map(list.map((t) => [t.id, t]));
        // Only the list that was reordered holds every one of these.
        if (!taskIds.every((id) => tasksById.has(id))) return list;

        const reordered = taskIds.map((id, i) => ({
          ...tasksById.get(id)!,
          sortOrder: newKeys[i],
        }));
        // Preserve tasks not in the reorder set (e.g. completed tasks)
        return [...reordered, ...list.filter((t) => !reorderedIds.has(t.id))];
      });

      return { rollback };
    },
    onError: (_err, _vars, ctx) => {
      ctx?.rollback();
      onError?.();
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: tasksQueryKeys.all });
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
      const { id, tagIds: _, ...patch } = input;
      const current = findCachedTask(queryClient, id);
      const next = current && { ...current, ...patch };
      // A completed task is listed by its completion day, not its start date.
      const moves = patch.startDate !== undefined && !next?.dateCompleted;

      const rollback = await optimisticTaskUpdate(queryClient, (list, key) => {
        const patched = patchTask(list, id, patch);
        return next && moves ? relocateTask(patched, key, next) : patched;
      });

      return { rollback };
    },
    onError: (_err, _vars, ctx) => {
      ctx?.rollback();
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
      const movedTask = findCachedTask(queryClient, taskId);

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

      const rollback = await optimisticTaskUpdate(queryClient, (list, key) => {
        if (!movedTask) return list;

        // Append after the last incomplete task on the target list.
        const last = list
          .filter((t) => !t.dateCompleted && t.id !== taskId)
          .pop();

        return relocateTask(list, key, {
          ...movedTask,
          startDate: date,
          sortOrder: generateKeyBetween(last?.sortOrder ?? null, null),
          ...(dateCompleted !== undefined ? { dateCompleted } : {}),
        });
      });

      return { rollback };
    },
    onError: (_err, _vars, ctx) => {
      ctx?.rollback();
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
      const rollback = await optimisticTaskUpdate(queryClient, (list) =>
        list.filter((t) => t.id !== taskId),
      );

      return { rollback };
    },
    onError: (_err, _vars, ctx) => {
      ctx?.rollback();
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
      // Update in place \u2014 don't re-sort. Keeping the row in its current slot
      // avoids the clicked checkbox detaching from the DOM mid-interaction
      // when onSettled triggers a refetch.
      const rollback = await optimisticTaskUpdate(queryClient, (list) =>
        patchTask(list, taskId, { dateCompleted }),
      );

      return { rollback };
    },
    onError: (_err, _vars, ctx) => {
      ctx?.rollback();
    },
    onSettled: () => {
      // Invalidate all task queries
      queryClient.invalidateQueries({ queryKey: tasksQueryKeys.all });
    },
  });
};
