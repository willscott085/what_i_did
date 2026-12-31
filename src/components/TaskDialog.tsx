import { useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Drawer,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "~/components/ui/drawer";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { TagMultiSelect } from "~/components/TagMultiSelect";
import { MarkdownEditor } from "~/components/MarkdownEditor";
import { DateTimePicker } from "~/components/DateTimePicker";
import {
  ItemSchedulesSection,
  type ItemSchedulesSectionHandle,
} from "~/components/ItemSchedulesSection";
import { SubtaskList } from "~/components/SubtaskList";
import {
  useCreateTask,
  useUpdateFullTask,
  useCompleteTask,
  useDeleteTask,
} from "~/features/tasks/mutations";
import { fetchTaskQueryOptions } from "~/features/tasks/queries";
import { Task, TaskWithRelations } from "~/features/tasks/types";
import { sameIds, useDraft } from "~/hooks/useDraft";

interface TaskDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  task?: Task | null;
  defaultStartDate?: string;
  defaultParentTaskId?: string;
  defaultTagIds?: string[];
}

export function TaskDialog({
  open,
  onOpenChange,
  task,
  defaultStartDate,
  defaultParentTaskId,
  defaultTagIds,
}: TaskDialogProps) {
  const { data: taskWithRelations, isError } = useQuery({
    ...fetchTaskQueryOptions(task?.id ?? ""),
    enabled: open && !!task?.id,
    staleTime: 0,
  });

  const resolvedTask: TaskWithRelations | null = task?.id
    ? (taskWithRelations ??
      (isError
        ? {
            ...task,
            subtasks: [],
            tags: task.tags.map((t) => ({
              ...t,
              description: null,
              color: null,
              datePinned: null,
              dateArchived: null,
              userId: task.userId,
              dateCreated: task.dateCreated,
              updatedAt: task.dateCreated,
            })),
          }
        : null))
    : null;
  const formKey = `${open}-${task?.id ?? "new"}-${resolvedTask?.id ?? "pending"}`;

  return (
    <Drawer open={open} onOpenChange={onOpenChange} direction="right">
      <DrawerContent>
        {task?.id && !resolvedTask ? (
          // Never the empty form: submitting it would create a second task.
          <DrawerHeader>
            <DrawerTitle>
              {taskWithRelations === null ? "Task not found" : "Loading…"}
            </DrawerTitle>
          </DrawerHeader>
        ) : (
          <TaskDialogForm
            key={formKey}
            task={resolvedTask}
            defaultStartDate={defaultStartDate}
            defaultParentTaskId={defaultParentTaskId}
            defaultTagIds={defaultTagIds}
            onOpenChange={onOpenChange}
          />
        )}
      </DrawerContent>
    </Drawer>
  );
}

function TaskDialogForm({
  task,
  defaultStartDate,
  defaultParentTaskId,
  defaultTagIds,
  onOpenChange,
}: {
  task?: TaskWithRelations | null;
  defaultStartDate?: string;
  defaultParentTaskId?: string;
  defaultTagIds?: string[];
  onOpenChange: (open: boolean) => void;
}) {
  const isEditing = !!task;

  const title = useDraft(task?.title ?? "");
  const notes = useDraft(task?.notes ?? "");
  const startDate = useDraft(task?.startDate ?? defaultStartDate ?? "");
  const tagIds = useDraft(
    task?.tags?.map((t) => t.id) ?? defaultTagIds ?? [],
    sameIds,
  );
  const subtasks = task?.subtasks ?? [];

  const { mutateAsync: createTask, isPending: isCreating } = useCreateTask();
  const { mutateAsync: updateFullTask, isPending: isUpdating } =
    useUpdateFullTask();
  const { mutate: createSubtask } = useCreateTask();
  const { mutate: completeSubtask } = useCompleteTask();
  const { mutate: deleteSubtask } = useDeleteTask();

  const schedulesSectionRef = useRef<ItemSchedulesSectionHandle>(null);

  const isPending = isCreating || isUpdating;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.value.trim()) return;

    try {
      if (isEditing && task) {
        // Only what was edited: the rest may have changed since it was loaded.
        const changes = {
          ...(title.changed && { title: title.value.trim() }),
          ...(notes.changed && { notes: notes.value || null }),
          ...(startDate.changed && { startDate: startDate.value || null }),
          ...(tagIds.changed && { tagIds: tagIds.value }),
        };
        if (Object.keys(changes).length > 0) {
          await updateFullTask({ id: task.id, ...changes });
        }
        // Persist any in-progress reminder the user typed but didn't
        // explicitly click "Add reminder" for.
        await schedulesSectionRef.current?.commitPending();
      } else {
        await createTask({
          title: title.value.trim(),
          notes: notes.value || undefined,
          startDate: startDate.value || undefined,
          parentTaskId: defaultParentTaskId,
          tagIds: tagIds.value.length > 0 ? tagIds.value : undefined,
        });
      }
    } catch {
      // The error toast is global; stay open so nothing typed is lost.
      return;
    }

    onOpenChange(false);
  }

  function handleAddSubtask(subtaskTitle: string) {
    if (!task) return;
    createSubtask({ title: subtaskTitle, parentTaskId: task.id });
  }

  function handleCompleteSubtask(taskId: string, completed: boolean) {
    const dateCompleted = completed ? new Date().toISOString() : null;
    completeSubtask({ taskId, dateCompleted });
  }

  function handleDeleteSubtask(taskId: string) {
    deleteSubtask(taskId);
  }

  return (
    <>
      <DrawerHeader className="shrink-0">
        <DrawerTitle>{isEditing ? "Edit Task" : "New Task"}</DrawerTitle>
      </DrawerHeader>

      <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        <div className="scrollbar-hide flex flex-1 flex-col justify-center overflow-x-hidden overflow-y-auto">
          <div className="space-y-4 pb-16">
            {/* Title */}
            <div className="space-y-1.5 px-4">
              <Label htmlFor="task-title">Title</Label>
              <Input
                id="task-title"
                type="text"
                placeholder="What needs to be done?"
                value={title.value}
                onChange={(e) => title.set(e.target.value)}
                autoFocus
                spellCheck
              />
            </div>

            {/* Start Date */}
            <div className="space-y-1.5 px-4">
              <div className="flex items-center justify-between">
                <Label htmlFor="task-start-date">Start Date</Label>
                {startDate.value && (
                  <button
                    type="button"
                    className="cursor-pointer text-xs text-blue-500 hover:text-blue-600"
                    onClick={() => startDate.set("")}
                  >
                    Clear
                  </button>
                )}
              </div>
              <DateTimePicker
                id="task-start-date"
                mode="date"
                value={startDate.value}
                onChange={startDate.set}
                placeholder="No start date"
              />
            </div>

            {/* Tags */}
            <div className="space-y-1.5 px-4">
              <Label>Tags</Label>
              <TagMultiSelect
                selectedTagIds={tagIds.value}
                onChange={tagIds.set}
              />
            </div>

            {/* Notes */}
            <div className="space-y-1.5 px-4">
              <Label htmlFor="task-notes">Notes</Label>
              <MarkdownEditor
                id="task-notes"
                value={notes.value}
                onChange={notes.set}
                placeholder="Add notes…"
                size="sm"
              />
            </div>

            {/* Subtasks (only in edit mode) */}
            {isEditing && (
              <div className="space-y-1.5 px-4">
                <Label>Subtasks</Label>
                <SubtaskList
                  subtasks={subtasks}
                  onAdd={handleAddSubtask}
                  onComplete={handleCompleteSubtask}
                  onDelete={handleDeleteSubtask}
                />
              </div>
            )}

            {/* Reminders (only in edit mode — schedules attach to existing items) */}
            {isEditing && task && (
              <div className="space-y-1.5 px-4">
                <ItemSchedulesSection
                  ref={schedulesSectionRef}
                  itemId={task.id}
                />
              </div>
            )}
          </div>
        </div>

        <DrawerFooter className="bg-background border-border shrink-0 border-t p-4">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={isPending || !title.value.trim()}>
            {isEditing ? "Save" : "Create"}
          </Button>
        </DrawerFooter>
      </form>
    </>
  );
}
