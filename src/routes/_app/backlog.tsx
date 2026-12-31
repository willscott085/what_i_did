import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronRightIcon, PlusIcon } from "lucide-react";
import { useMemo, useState, useSyncExternalStore } from "react";
import { useAppLayout } from "~/components/AppLayoutContext";
import { ListStatus } from "~/components/ListStatus";
import { SortableList } from "~/components/SortableList";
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
  // Memoized: SortableList drops a pending drag order when `items` changes.
  const [activeTasks, completedTasks] = useMemo(() => {
    const tasks = tasksQuery.data ?? [];
    return [
      tasks.filter((t) => !t.dateCompleted),
      tasks.filter((t) => t.dateCompleted),
    ];
  }, [tasksQuery.data]);
  const [showCompleted, setShowCompleted] = useState(false);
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

  function renderList(tasks: Task[]) {
    if (!hydrated) {
      return (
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
      );
    }

    return (
      <SortableList
        items={tasks}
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
      </SortableList>
    );
  }

  return (
    <div className="flex min-h-full flex-col justify-center">
      <section>
        <header className="flex items-center justify-start gap-2">
          <h2 className="text-lg font-medium lg:pl-8">Backlog</h2>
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
        <div>{renderList(activeTasks)}</div>
        {completedTasks.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground -ml-2.5 h-11 lg:ml-5.5 lg:h-8"
            onClick={() => setShowCompleted(!showCompleted)}
            aria-expanded={showCompleted}
          >
            {showCompleted ? <ChevronDownIcon /> : <ChevronRightIcon />}
            {`${showCompleted ? "Hide" : "Show"} completed (${completedTasks.length})`}
          </Button>
        )}
        {showCompleted && <div>{renderList(completedTasks)}</div>}
      </section>
    </div>
  );
}
