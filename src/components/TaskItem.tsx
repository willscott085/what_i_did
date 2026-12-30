import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { clsx } from "clsx";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  BellIcon,
  GripVertical,
  PencilIcon,
  SquareIcon,
  SquareCheckBigIcon,
  Trash2Icon,
} from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Markdown } from "~/components/Markdown";
import { SubtaskList } from "~/components/SubtaskList";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "~/components/ui/tooltip";
import {
  useCompleteTask,
  useCreateTask,
  useDeleteTask,
  useUpdateFullTask,
} from "~/features/tasks/mutations";
import { fetchSubtasksQueryOptions } from "~/features/tasks/queries";
import { useDraft } from "~/hooks/useDraft";
import { useIsTruncated } from "~/hooks/useIsTruncated";
import { Task } from "~/features/tasks/types";
import { vibrate } from "~/utils/haptics";

interface TaskItemProps {
  task: Task;
  isDragging: boolean;
  onEdit?: (task: Task) => void;
  onDelete?: (taskId: string) => void;
  hideTags?: boolean;
  hideEmptyNotes?: boolean;
  hasReminder?: boolean;
  dragAttributes?: React.HTMLAttributes<HTMLButtonElement>;
  dragListeners?: React.HTMLAttributes<HTMLButtonElement>;
}

export function TaskItem({
  task,
  isDragging,
  onEdit,
  onDelete,
  hideTags,
  hideEmptyNotes,
  hasReminder,
  dragAttributes = {},
  dragListeners = {},
}: TaskItemProps) {
  const [expanded, setExpanded] = useState(false);
  const [editingNotes, setEditingNotes] = useState(false);
  const notesRef = useRef<HTMLTextAreaElement>(null);

  const taskTags = task.tags ?? [];

  const { data: subtasks = [] } = useQuery({
    ...fetchSubtasksQueryOptions(task.id),
    enabled: expanded,
  });

  const { mutate: createSubtask } = useCreateTask();
  const { mutate: completeSubtask } = useCompleteTask();
  const { mutate: deleteSubtask } = useDeleteTask();

  const subtaskCount = expanded ? subtasks.length : (task.subtaskCount ?? 0);
  const completedSubtasks = expanded
    ? subtasks.filter((s) => s.dateCompleted).length
    : (task.completedSubtaskCount ?? 0);

  const title = useDraft(task.title);
  const notes = useDraft(task.notes ?? "");
  // One per field, so that each save gets its own success callback.
  const { mutate: saveTitle } = useUpdateFullTask();
  const { mutate: saveNotes } = useUpdateFullTask();
  const { mutate: completeTask } = useCompleteTask();

  function commitTitle() {
    if (!title.changed) return;
    const sent = title.value;
    if (!sent.trim()) return title.set(task.title);
    saveTitle(
      { id: task.id, title: sent },
      { onSuccess: () => title.settle(sent) },
    );
  }

  function commitNotes() {
    if (!notes.changed) return;
    const sent = notes.value;
    saveNotes(
      { id: task.id, notes: sent || null },
      { onSuccess: () => notes.settle(sent) },
    );
  }

  function toggleCompleted() {
    if (!task.dateCompleted) vibrate();
    completeTask({
      taskId: task.id,
      dateCompleted: task.dateCompleted ? null : new Date().toISOString(),
    });
  }

  function handleAddSubtask(title: string) {
    createSubtask({ title, parentTaskId: task.id });
  }

  function handleCompleteSubtask(taskId: string, completed: boolean) {
    if (completed) vibrate();
    completeSubtask({
      taskId,
      dateCompleted: completed ? new Date().toISOString() : null,
    });
  }

  function handleDeleteSubtask(taskId: string) {
    deleteSubtask(taskId);
  }

  return (
    <div
      className={clsx(
        "group/task relative",
        "origin-left transition-transform duration-150 ease-out",
        isDragging && "z-10 scale-105 opacity-80",
      )}
    >
      <div className="-mr-3.5 flex min-w-0 items-start lg:mr-0 lg:gap-2">
        {/* Drag Handle */}
        {task.dateCompleted && Object.keys(dragListeners).length === 0 ? (
          <span
            className="-ml-4 size-11 shrink-0 lg:-ml-2 lg:size-8"
            aria-hidden="true"
          />
        ) : (
          <div className="flex h-11 items-center lg:h-7.5">
            <button
              type="button"
              {...dragAttributes}
              {...dragListeners}
              className="hover-show -ml-4 flex size-11 cursor-grab touch-none items-center justify-center text-(--task-drag-handle) transition-opacity group-hover/task:opacity-100 hover:text-(--task-drag-handle-hover) lg:-ml-2 lg:size-8"
              aria-label="Drag to move"
            >
              <GripVertical className="size-4" />
            </button>
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            e.stopPropagation();
            commitTitle();
          }}
          className="flex min-w-0 grow items-start lg:gap-2"
        >
          <div className="flex h-11 items-center lg:h-7.5">
            <button
              type="button"
              id={`${task.id}-completed`}
              role="checkbox"
              aria-checked={!!task.dateCompleted}
              onClick={toggleCompleted}
              className="text-muted-foreground/50 hover:text-muted-foreground flex size-11 cursor-pointer items-center justify-center transition-colors lg:size-auto"
            >
              {task.dateCompleted ? (
                <SquareCheckBigIcon className="size-5" />
              ) : (
                <SquareIcon className="size-5" />
              )}
            </button>
          </div>

          <div className="relative flex min-w-0 grow flex-col">
            <div className="flex items-center gap-2">
              {!hideTags && taskTags.length > 0 && (
                <div className="flex shrink-0 items-center gap-1 overflow-hidden">
                  {taskTags.map((tag) => (
                    <TruncatedTagBadge key={tag.id} tag={tag} />
                  ))}
                </div>
              )}
              {hasReminder && (
                <BellIcon
                  className="text-muted-foreground/60 size-3.5 shrink-0"
                  aria-label="Has reminder"
                />
              )}
              <Input
                type="text"
                id={`${task.id}-title`}
                aria-label={title.value}
                title={title.value}
                value={title.value}
                onBlur={commitTitle}
                onChange={(e) => title.set(e.target.value)}
                onClick={() => {
                  if (task.dateCompleted) {
                    if (!navigator.clipboard?.writeText) return;
                    navigator.clipboard.writeText(title.value).then(
                      () => toast.success("Copied task label"),
                      () => toast.error("Failed to copy"),
                    );
                  }
                }}
                readOnly={!!task.dateCompleted}
                tabIndex={task.dateCompleted ? -1 : undefined}
                className={clsx(
                  "h-11 truncate border-0 p-0 shadow-none focus-visible:ring-0 lg:h-7.5 dark:bg-transparent",
                  "min-w-0 flex-1",
                  task.dateCompleted &&
                    "text-muted-foreground cursor-copy line-through",
                )}
              />
            </div>

            {/* Notes */}
            {!task.dateCompleted && !(hideEmptyNotes && !task.notes) && (
              <div className="relative">
                {/* Edit textarea — always mounted, hidden when not editing */}
                <textarea
                  ref={notesRef}
                  value={notes.value}
                  onChange={(e) => notes.set(e.target.value)}
                  onBlur={() => {
                    commitNotes();
                    setEditingNotes(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.currentTarget.blur();
                    }
                  }}
                  rows={1}
                  placeholder="Add notes…"
                  className={clsx(
                    "text-muted-foreground field-sizing-content min-h-0 w-full resize-none border-0 bg-transparent p-0 text-xs leading-normal shadow-none outline-none focus-visible:ring-0",
                    !editingNotes && "invisible absolute inset-0",
                  )}
                />

                {/* Display layer — visible when not editing */}
                {!editingNotes &&
                  (notes.value ? (
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        setEditingNotes(true);
                        requestAnimationFrame(() => notesRef.current?.focus());
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setEditingNotes(true);
                          requestAnimationFrame(() =>
                            notesRef.current?.focus(),
                          );
                        }
                      }}
                      className="text-muted-foreground mb-1 line-clamp-3 cursor-text text-xs leading-normal break-all"
                    >
                      <Markdown className="[&_p]:m-0">{notes.value}</Markdown>
                    </div>
                  ) : !hideEmptyNotes ? (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingNotes(true);
                        requestAnimationFrame(() => notesRef.current?.focus());
                      }}
                      className="text-muted-foreground/50 hover:text-muted-foreground hover-show cursor-text text-xs group-hover/task:opacity-100"
                    >
                      Add notes…
                    </button>
                  ) : null)}
              </div>
            )}

            {/* Expanded subtasks area */}
            {expanded && (
              <div className="my-2">
                <SubtaskList
                  subtasks={subtasks}
                  onAdd={handleAddSubtask}
                  onComplete={handleCompleteSubtask}
                  onDelete={handleDeleteSubtask}
                  readOnly={!!task.dateCompleted}
                />
              </div>
            )}
          </div>
        </form>

        {/* Subtask count */}
        {subtaskCount > 0 && (
          <div className="flex h-11 items-center lg:h-7.5">
            <button
              type="button"
              onClick={() => setExpanded(!expanded)}
              className="text-muted-foreground hover:bg-accent h-11 shrink-0 rounded px-1.5 py-0.5 text-xs lg:h-auto"
            >
              {completedSubtasks}/{subtaskCount}
            </button>
          </div>
        )}

        {/* Expand/collapse toggle */}
        <div className="flex h-11 items-center lg:h-7.5">
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            className="text-muted-foreground hover:text-foreground hover-show flex size-11 shrink-0 items-center justify-center transition-opacity group-hover/task:opacity-100 lg:size-8"
            aria-label={expanded ? "Collapse subtasks" : "Expand subtasks"}
          >
            {expanded ? (
              <ChevronDownIcon className="size-4" />
            ) : (
              <ChevronRightIcon className="size-4" />
            )}
          </button>
        </div>

        {/* Action buttons */}
        {onEdit && (
          <div className="flex h-11 items-center lg:h-7.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-row"
              className="hover-show group-hover/task:opacity-100"
              onClick={() => onEdit(task)}
              aria-label="Edit task"
            >
              <PencilIcon className="size-3.5" />
            </Button>
          </div>
        )}
        {onDelete && (
          <div className="flex h-11 items-center lg:h-7.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-row"
              className="hover:text-destructive hover-show group-hover/task:opacity-100"
              onClick={() => onDelete(task.id)}
              aria-label="Delete task"
            >
              <Trash2Icon className="size-3.5" />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function TruncatedTagBadge({ tag }: { tag: { id: string; name: string } }) {
  const [ref, isTruncated] = useIsTruncated<HTMLSpanElement>();

  const link = (
    <Link
      to="/tag/$tagId"
      params={{ tagId: tag.id }}
      className="bg-muted hover:bg-muted/80 inline-flex max-w-24 rounded px-1.5 py-0.5 text-[10px] leading-tight"
      onClick={(e) => e.stopPropagation()}
    >
      <span ref={ref} className="text-muted-foreground truncate">
        {tag.name}
      </span>
    </Link>
  );

  if (!isTruncated) return link;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent>{tag.name}</TooltipContent>
    </Tooltip>
  );
}
