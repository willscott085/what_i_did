import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { PlusIcon } from "lucide-react";
import { useMemo, useSyncExternalStore } from "react";
import { useAppLayout } from "~/components/AppLayoutContext";
import { ListStatus } from "~/components/ListStatus";
import { NoteItem } from "~/components/NoteItem";
import { SortableList } from "~/components/SortableList";
import { TaskItem } from "~/components/TaskItem";
import { Button } from "~/components/ui/button";
import {
  useDeleteNote,
  useMoveNoteToDate,
  useReorderNotes,
} from "~/features/notes/mutations";
import { fetchNotesForDateQueryOptions } from "~/features/notes/queries";
import { Note } from "~/features/notes/types";
import {
  useDeleteTask,
  useMoveTaskToDate,
  useReorderTasks,
} from "~/features/tasks/mutations";
import { fetchTasksForDateQueryOptions } from "~/features/tasks/queries";
import { Task } from "~/features/tasks/types";
import { schedulesQueryOptions } from "~/features/schedules/queries";

interface DayViewProps {
  selectedDate: Date;
  onOpenDialog: (task?: Task | null) => void;
  onDragActiveChange?: (taskId: string | null) => void;
  onDragOverDate?: (date: string | null) => void;
}

export function DayView({
  selectedDate,
  onOpenDialog,
  onDragActiveChange,
  onDragOverDate,
}: DayViewProps) {
  const dateStr = format(selectedDate, "yyyy-MM-dd");
  const { handleOpenNoteDialog } = useAppLayout();
  const tasksQuery = useQuery(fetchTasksForDateQueryOptions(dateStr));
  const notesQuery = useQuery(fetchNotesForDateQueryOptions(dateStr));
  const tasks = tasksQuery.data ?? [];
  const dayNotes = notesQuery.data ?? [];
  const { data: allSchedules = [] } = useQuery(schedulesQueryOptions());
  const itemsWithReminder = useMemo(
    () => new Set(allSchedules.map((s) => s.itemId)),
    [allSchedules],
  );

  const { mutate: moveTaskToDate } = useMoveTaskToDate();
  const { mutate: deleteNoteMutation } = useDeleteNote();
  const { mutate: moveNoteToDate } = useMoveNoteToDate();
  const { mutate: reorderNotes } = useReorderNotes();

  const hydrated = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  const { mutate: reorderTasks } = useReorderTasks();
  const { mutate: deleteTaskMutation } = useDeleteTask();

  function handleEdit(task: Task) {
    onOpenDialog(task);
  }

  function handleDelete(taskId: string) {
    deleteTaskMutation(taskId);
  }

  function handleDropOnDate(taskId: string, date: string) {
    moveTaskToDate({ taskId, date });
  }

  function handleEditNote(note: Note) {
    handleOpenNoteDialog(note);
  }

  function handleDeleteNote(noteId: string) {
    deleteNoteMutation(noteId);
  }

  function handleNoteDropOnDate(noteId: string, date: string) {
    moveNoteToDate({ id: noteId, date });
  }

  return (
    <div className="flex min-h-full flex-col justify-center">
      <section>
        <header className="flex items-center justify-start gap-2">
          <h2 className="text-lg font-medium lg:pl-8">
            {format(selectedDate, "EEEE, d MMMM yyyy")}
          </h2>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => onOpenDialog(null)}
            aria-label="Add task"
          >
            <PlusIcon className="size-5" />
          </Button>
        </header>
        {(!tasksQuery.data || !notesQuery.data) && (
          <ListStatus queries={[tasksQuery, notesQuery]} />
        )}
        <div>
          {hydrated ? (
            <SortableList
              items={tasks}
              date={dateStr}
              onReorder={(taskIds) => reorderTasks(taskIds)}
              onDragActiveChange={onDragActiveChange}
              onDropOnDate={handleDropOnDate}
              onDragOverDate={onDragOverDate}
              completedChildren={(
                task,
                isDragging,
                dragAttributes,
                dragListeners,
              ) => (
                <TaskItem
                  key={task.id}
                  task={task}
                  onEdit={handleEdit}
                  onDelete={handleDelete}
                  isDragging={isDragging}
                  dragAttributes={dragAttributes}
                  dragListeners={dragListeners}
                  hideEmptyNotes
                  hasReminder={itemsWithReminder.has(task.id)}
                />
              )}
            >
              {(task, isDragging, dragAttributes, dragListeners) => (
                <TaskItem
                  key={task.id}
                  task={task}
                  onEdit={handleEdit}
                  onDelete={handleDelete}
                  isDragging={isDragging}
                  dragAttributes={dragAttributes}
                  dragListeners={dragListeners}
                  hideEmptyNotes
                  hasReminder={itemsWithReminder.has(task.id)}
                />
              )}
            </SortableList>
          ) : (
            <ul>
              {tasks.map((task) => (
                <TaskItem
                  key={task.id}
                  task={task}
                  onEdit={handleEdit}
                  onDelete={handleDelete}
                  isDragging={false}
                  hideEmptyNotes
                  hasReminder={itemsWithReminder.has(task.id)}
                />
              ))}
            </ul>
          )}
        </div>

        {/* Notes for this date */}
        {dayNotes.length > 0 && tasks.length > 0 && (
          <div className="text-muted-foreground/20 overflow-hidden py-1 tracking-[0.3em] whitespace-nowrap select-none lg:pl-8">
            ·······························································
          </div>
        )}
        {dayNotes.length > 0 && (
          <div>
            {hydrated ? (
              <SortableList
                items={dayNotes}
                date={dateStr}
                onReorder={(noteIds) => reorderNotes(noteIds)}
                onDropOnDate={handleNoteDropOnDate}
                onDragOverDate={onDragOverDate}
              >
                {(note, isDragging, dragAttributes, dragListeners) => (
                  <NoteItem
                    key={note.id}
                    note={note}
                    onEdit={handleEditNote}
                    onDelete={handleDeleteNote}
                    isDragging={isDragging}
                    dragAttributes={dragAttributes}
                    dragListeners={dragListeners}
                    hasReminder={itemsWithReminder.has(note.id)}
                  />
                )}
              </SortableList>
            ) : (
              <ul>
                {dayNotes.map((note) => (
                  <NoteItem
                    key={note.id}
                    note={note}
                    onEdit={handleEditNote}
                    onDelete={handleDeleteNote}
                    hasReminder={itemsWithReminder.has(note.id)}
                  />
                ))}
              </ul>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
