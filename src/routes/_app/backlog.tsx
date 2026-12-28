import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useMemo, useSyncExternalStore } from "react";
import { useAppLayout } from "~/components/AppLayoutContext";
import { ListStatus } from "~/components/ListStatus";
import { SortableTaskList } from "~/components/SortableTaskList";
import { TaskItem } from "~/components/TaskItem";
import { Button } from "~/components/ui/button";
import {
  useDeleteTask,
  useMoveTaskToDate,
  useReorderTasks,
} from "~/features/tasks/mutations";
import { fetchBacklogTasksQueryOptions } from "~/features/tasks/queries";
import { Task } from "~/features/tasks/types";
import { schedulesQueryOptions } from "~/features/schedules/queries";

export const Route = createFileRoute("/_app/backlog")({
  head: () => ({
    meta: [{ title: "Backlog - whatIdid" }],
  }),
  loader: async ({ context }) => {
    await Promise.all([
      context.queryClient.ensureQueryData(fetchBacklogTasksQueryOptions()),
      context.queryClient.ensureQueryData(schedulesQueryOptions()),
    ]);
    return null;
  },
  component: Backlog,
});

function Backlog() {
  const { setDragOverDate, handleOpenDialog } = useAppLayout();

  const tasksQuery = useQuery(fetchBacklogTasksQueryOptions());
  const tasks = tasksQuery.data ?? [];
  const { data: allSchedules = [] } = useQuery(schedulesQueryOptions());
  const itemsWithReminder = useMemo(
    () => new Set(allSchedules.map((s) => s.itemId)),
    [allSchedules],
  );

  const { mutate: moveTaskToDate } = useMoveTaskToDate();

  const hydrated = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  const { mutate: reorderTasks } = useReorderTasks();
  const { mutate: deleteTaskMutation } = useDeleteTask();

  function handleEdit(task: Task) {
    handleOpenDialog(task);
  }

  function handleDelete(taskId: string) {
    deleteTaskMutation(taskId);
  }

  function handleDropOnDate(taskId: string, date: string) {
    moveTaskToDate({ taskId, date });
  }

  return (
    <div className="flex min-h-full flex-col justify-center">
      <section>
        <header className="flex items-center justify-start gap-2">
          <h2 className="pl-8 text-lg font-medium">Backlog</h2>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => handleOpenDialog(null)}
            aria-label="Add task"
          >
            <PlusIcon className="size-5" />
          </Button>
        </header>
        {!tasksQuery.data && <ListStatus queries={[tasksQuery]} />}
        <div>
          {hydrated ? (
            <SortableTaskList
              tasks={tasks}
              onReorder={(taskIds) => reorderTasks(taskIds)}
              onDropOnDate={handleDropOnDate}
              onDragOverDate={setDragOverDate}
            >
              {(task, isDragging, dragAttributes, dragListeners) => (
                <TaskItem
                  key={task.id}
                  task={task}
                  onEdit={handleEdit}
                  onDelete={handleDelete}
                  isDragging={isDragging}
                  hideEmptyNotes
                  dragAttributes={dragAttributes}
                  dragListeners={dragListeners}
                  hasReminder={itemsWithReminder.has(task.id)}
                />
              )}
            </SortableTaskList>
          ) : (
            <ul>
              {tasks.map((task) => (
                <TaskItem
                  key={task.id}
                  task={task}
                  onEdit={handleEdit}
                  onDelete={handleDelete}
                  isDragging={false}
                  hasReminder={itemsWithReminder.has(task.id)}
                />
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
