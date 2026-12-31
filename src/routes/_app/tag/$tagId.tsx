import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import {
  type ComponentProps,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useAppLayout } from "~/components/AppLayoutContext";
import { DraggableList } from "~/components/DraggableTaskList";
import { ListStatus } from "~/components/ListStatus";
import { NoteItem } from "~/components/NoteItem";
import { ReminderItem } from "~/components/ReminderItem";
import { ShowHiddenButton } from "~/components/ShowHiddenButton";
import { SortableList } from "~/components/SortableList";
import { TaskItem } from "~/components/TaskItem";
import { Button } from "~/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "~/components/ui/popover";
import { fetchEventsByTagQueryOptions } from "~/features/events/queries";
import { useDeleteNote, useUpdateNote } from "~/features/notes/mutations";
import { fetchNotesByTagQueryOptions } from "~/features/notes/queries";
import { Note } from "~/features/notes/types";
import type { SnoozeDuration } from "~/features/schedules/consts";
import {
  useDeleteSchedule,
  useDismissSchedule,
  useSnoozeSchedule,
} from "~/features/schedules/mutations";
import { schedulesQueryOptions } from "~/features/schedules/queries";
import type { ScheduleWithItem } from "~/features/schedules/types";
import { useDeleteTag, useUpdateTag } from "~/features/tags/mutations";
import { fetchTagsQueryOptions } from "~/features/tags/queries";
import {
  useDeleteTask,
  useMoveTaskToDate,
  useReorderTasksInTag,
} from "~/features/tasks/mutations";
import { fetchTasksByTagQueryOptions } from "~/features/tasks/queries";
import { Task } from "~/features/tasks/types";
import { useNow } from "~/hooks/useNow";

export const Route = createFileRoute("/_app/tag/$tagId")({
  head: () => ({
    meta: [{ title: "Tag - whatIdid" }],
  }),
  loader: async ({ context, params }) => {
    await Promise.all([
      context.queryClient.ensureQueryData(
        fetchTasksByTagQueryOptions(params.tagId),
      ),
      context.queryClient.ensureQueryData(
        fetchNotesByTagQueryOptions(params.tagId),
      ),
      context.queryClient.ensureQueryData(
        fetchEventsByTagQueryOptions(params.tagId),
      ),
      context.queryClient.ensureQueryData(schedulesQueryOptions()),
    ]);
    return null;
  },
  // Pinned tags link from one tag page to another: do not carry edits over.
  remountDeps: ({ params }) => params,
  component: TagView,
});

function TagView() {
  const { tagId } = Route.useParams();
  const {
    setDragOverDate,
    handleOpenDialog,
    handleOpenNoteDialog,
    handleOpenReminderDialog,
  } = useAppLayout();

  const tasksQuery = useQuery(fetchTasksByTagQueryOptions(tagId));
  const notesQuery = useQuery(fetchNotesByTagQueryOptions(tagId));
  const eventsQuery = useQuery(fetchEventsByTagQueryOptions(tagId));
  const schedulesQuery = useQuery(schedulesQueryOptions());
  const queries = [tasksQuery, notesQuery, eventsQuery, schedulesQuery];
  const loaded = queries.every((q) => q.data !== undefined);
  const data = tasksQuery.data;
  const tagNotes = notesQuery.data ?? [];
  const tagEvents = useMemo(() => eventsQuery.data ?? [], [eventsQuery.data]);
  const allSchedules = useMemo(
    () => schedulesQuery.data ?? [],
    [schedulesQuery.data],
  );
  const tagName = data?.tag?.name ?? "Tag";
  const tagDescription = data?.tag?.description ?? null;
  // Memoized: SortableList drops a pending drag order when `items` changes.
  const [openTasks, completedTasks] = useMemo(() => {
    const tasks = data?.tasks ?? [];
    return [
      tasks.filter((t) => !t.dateCompleted),
      tasks.filter((t) => t.dateCompleted),
    ];
  }, [data?.tasks]);
  const hasTasks = openTasks.length + completedTasks.length > 0;
  const [showCompleted, setShowCompleted] = useState(false);

  // Index schedules by the item they attach to so we can render a bell on
  // tasks/notes and pull ScheduleWithItem records for events in this tag.
  const schedulesByItem = useMemo(() => {
    const map = new Map<string, ScheduleWithItem[]>();
    for (const s of allSchedules) {
      const list = map.get(s.itemId) ?? [];
      list.push(s);
      map.set(s.itemId, list);
    }
    return map;
  }, [allSchedules]);

  const eventReminders = useMemo(() => {
    const result: ScheduleWithItem[] = [];
    for (const event of tagEvents) {
      const schedules = schedulesByItem.get(event.id);
      if (schedules) result.push(...schedules);
    }
    return result;
  }, [tagEvents, schedulesByItem]);

  const now = useNow(30_000);

  const hydrated = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  const { mutate: deleteTaskMutation } = useDeleteTask();
  const { mutate: moveTaskToDate } = useMoveTaskToDate();
  const { mutate: reorderTasks } = useReorderTasksInTag(tagId);
  const { mutate: updateTagMutation } = useUpdateTag();
  const { mutate: deleteNoteMutation } = useDeleteNote();
  const { mutate: updateNoteMutation } = useUpdateNote();
  const { mutate: deleteTagMutation } = useDeleteTag();
  const { data: allTags = [] } = useQuery(fetchTagsQueryOptions());
  const savedTag = allTags.find((t) => t.id === tagId);
  const pinned = !!savedTag?.datePinned;
  const archived = !!savedTag?.dateArchived;
  const { mutate: deleteScheduleMutation } = useDeleteSchedule();
  const { mutate: snoozeScheduleMutation } = useSnoozeSchedule();
  const { mutate: dismissScheduleMutation } = useDismissSchedule();
  const navigate = useNavigate();

  // ─── Inline title editing ─────────────────────────────────────────
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(tagName);
  const [titleError, setTitleError] = useState<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setTitleDraft(tagName);
  }, [tagName]);

  useEffect(() => {
    if (editingTitle) titleInputRef.current?.focus();
  }, [editingTitle]);

  // ─── Inline description editing ──────────────────────────────────
  const [editingDescription, setEditingDescription] = useState(false);
  const [descDraft, setDescDraft] = useState(tagDescription ?? "");
  const descTextareaRef = useRef<HTMLTextAreaElement>(null);
  const descCancelledRef = useRef(false);

  useEffect(() => {
    setDescDraft(tagDescription ?? "");
  }, [tagDescription]);

  useEffect(() => {
    if (editingDescription) descTextareaRef.current?.focus();
  }, [editingDescription]);

  function handleTitleSave() {
    const trimmed = titleDraft.trim();
    if (!trimmed) {
      setTitleError("Title cannot be empty");
      titleInputRef.current?.focus();
      return;
    }
    setTitleError(null);
    setEditingTitle(false);
    if (trimmed !== tagName) {
      updateTagMutation({ id: tagId, name: trimmed });
    }
  }

  function handleDescriptionSave() {
    if (descCancelledRef.current) {
      descCancelledRef.current = false;
      return;
    }
    const trimmed = descDraft.trim();
    setEditingDescription(false);
    const newDesc = trimmed || null;
    if (newDesc !== tagDescription) {
      updateTagMutation({ id: tagId, description: newDesc });
    }
  }

  function handleDeleteTag() {
    deleteTagMutation(tagId);
    // Leave at once: this page would only refetch a tag that is gone.
    navigate({ to: "/tags", replace: true });
  }

  function handleDropOnDate(taskId: string, date: string) {
    moveTaskToDate({ taskId, date });
  }

  function handleEdit(task: Task) {
    handleOpenDialog(task);
  }

  function handleDelete(taskId: string) {
    deleteTaskMutation(taskId);
  }

  function handleEditNote(note: Note) {
    handleOpenNoteDialog(note);
  }

  function handleDeleteNote(noteId: string) {
    deleteNoteMutation(noteId);
  }

  function handleNoteDropOnDate(noteId: string, date: string) {
    updateNoteMutation({ id: noteId, date });
  }

  function handleEditReminder(schedule: ScheduleWithItem) {
    handleOpenReminderDialog(schedule);
  }

  function handleDeleteReminder(scheduleId: string) {
    deleteScheduleMutation(scheduleId);
  }

  function handleSnoozeReminder(scheduleId: string, duration: SnoozeDuration) {
    snoozeScheduleMutation({ scheduleId, duration });
  }

  function handleDismissReminder(schedule: ScheduleWithItem) {
    dismissScheduleMutation(schedule.id);
  }

  function renderTask(
    task: Task,
    isDragging = false,
    dragAttributes?: ComponentProps<typeof TaskItem>["dragAttributes"],
    dragListeners?: ComponentProps<typeof TaskItem>["dragListeners"],
  ) {
    return (
      <TaskItem
        key={task.id}
        task={task}
        onEdit={handleEdit}
        onDelete={handleDelete}
        isDragging={isDragging}
        dragAttributes={dragAttributes}
        dragListeners={dragListeners}
        hideTags
        hideEmptyNotes
        hasReminder={schedulesByItem.has(task.id)}
      />
    );
  }

  return (
    <div className="flex min-h-full flex-col justify-center">
      <section>
        <header className="flex items-center gap-2 lg:pl-8">
          {editingTitle ? (
            <div className="flex-1">
              <input
                ref={titleInputRef}
                value={titleDraft}
                autoComplete="off"
                data-lpignore="true"
                data-1p-ignore
                data-form-type="other"
                onChange={(e) => {
                  setTitleDraft(e.target.value);
                  if (titleError) setTitleError(null);
                }}
                onBlur={handleTitleSave}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleTitleSave();
                  if (e.key === "Escape") {
                    setTitleDraft(tagName);
                    setTitleError(null);
                    setEditingTitle(false);
                  }
                }}
                className="text-foreground w-full border-none bg-transparent text-lg font-medium outline-none"
              />
              {titleError && (
                <p className="text-destructive mt-1 text-xs">{titleError}</p>
              )}
            </div>
          ) : (
            <h2
              role="button"
              tabIndex={0}
              className="min-w-0 cursor-pointer text-lg font-medium break-words"
              onClick={() => setEditingTitle(true)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setEditingTitle(true);
                }
              }}
              title="Click to edit"
            >
              {titleDraft}
            </h2>
          )}
          <Button
            variant="ghost"
            size="icon"
            onClick={() => handleOpenDialog(null)}
            aria-label="Add task"
          >
            <PlusIcon className="size-5" />
          </Button>
          {/* Without the tags list, it is not known if the tag is archived. */}
          {savedTag && (
            <>
              <Button
                variant="ghost"
                size="icon"
                onClick={() =>
                  updateTagMutation({ id: tagId, archived: !archived })
                }
                aria-label={archived ? "Unarchive tag" : "Archive tag"}
                title={archived ? "Unarchive this tag" : "Archive this tag"}
              >
                {archived ? (
                  <ArchiveRestoreIcon className="size-4" />
                ) : (
                  <ArchiveIcon className="size-4" />
                )}
              </Button>
              {/* An archived tag is not in the navigation. This is after
                  Archive so that Delete does not move under the pointer. */}
              {!archived && (
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() =>
                    updateTagMutation({ id: tagId, pinned: !pinned })
                  }
                  aria-label={
                    pinned ? "Unpin from navigation" : "Pin to navigation"
                  }
                  title={
                    pinned
                      ? "Unpin from the desktop navigation"
                      : "Pin to the desktop navigation"
                  }
                >
                  {pinned ? (
                    <PinOffIcon className="size-4" />
                  ) : (
                    <PinIcon className="size-4" />
                  )}
                </Button>
              )}
            </>
          )}
          {data?.tag && (
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="hover:text-destructive"
                  aria-label="Delete tag"
                >
                  <Trash2Icon className="size-4" />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" aria-label="Delete tag">
                <p className="text-sm font-medium break-words">
                  Delete &ldquo;{tagName}&rdquo;?
                </p>
                <p className="text-muted-foreground mt-1 text-sm">
                  Tasks, notes and reminders that use this tag are kept. They
                  only lose the tag.
                </p>
                <div className="mt-4 flex justify-end">
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={handleDeleteTag}
                  >
                    Delete
                  </Button>
                </div>
              </PopoverContent>
            </Popover>
          )}
        </header>

        {/* Inline description editing */}
        <div className="mt-1 lg:pr-4 lg:pl-8">
          {editingDescription ? (
            <textarea
              ref={descTextareaRef}
              value={descDraft}
              placeholder="Add a description…"
              onChange={(e) => setDescDraft(e.target.value)}
              onBlur={handleDescriptionSave}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  descCancelledRef.current = true;
                  setDescDraft(tagDescription ?? "");
                  setEditingDescription(false);
                }
              }}
              className="text-muted-foreground w-full resize-none border-none bg-transparent text-sm outline-none"
              rows={2}
            />
          ) : (
            <button
              type="button"
              className={`cursor-pointer text-left text-sm ${tagDescription ? "text-muted-foreground" : "text-muted-foreground/50 italic"}`}
              onClick={() => setEditingDescription(true)}
            >
              {tagDescription || "Add a description…"}
            </button>
          )}
        </div>

        {!loaded && <ListStatus queries={queries} />}

        <div className="mt-4">
          {hydrated ? (
            <SortableList
              items={openTasks}
              keepOrder
              onReorder={(taskIds) => reorderTasks(taskIds)}
              onDropOnDate={handleDropOnDate}
              onDragOverDate={setDragOverDate}
            >
              {renderTask}
            </SortableList>
          ) : (
            <ul>{openTasks.map((task) => renderTask(task))}</ul>
          )}
          {data && openTasks.length === 0 && (
            <p className="text-muted-foreground py-8 text-sm lg:pl-8">
              {hasTasks
                ? "No open tasks with this tag."
                : "No tasks with this tag."}
            </p>
          )}
          <ShowHiddenButton
            label="completed"
            count={completedTasks.length}
            shown={showCompleted}
            onToggle={() => setShowCompleted(!showCompleted)}
          />
          {showCompleted && (
            <DraggableList
              items={completedTasks}
              onDropOnDate={handleDropOnDate}
              onDragOverDate={setDragOverDate}
            >
              {renderTask}
            </DraggableList>
          )}
        </div>

        {/* Notes with this tag */}
        {tagNotes.length > 0 && hasTasks && (
          <div className="text-muted-foreground/20 overflow-hidden py-1 tracking-[0.3em] whitespace-nowrap select-none lg:pl-8">
            ·······························································
          </div>
        )}
        {tagNotes.length > 0 && (
          <div>
            <DraggableList
              items={tagNotes}
              onDropOnDate={handleNoteDropOnDate}
              onDragOverDate={setDragOverDate}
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
                  hideTags
                  hasReminder={schedulesByItem.has(note.id)}
                />
              )}
            </DraggableList>
          </div>
        )}

        {eventReminders.length > 0 && (
          <>
            {(hasTasks || tagNotes.length > 0) && (
              <div className="text-muted-foreground/20 overflow-hidden py-1 tracking-[0.3em] whitespace-nowrap select-none lg:pl-8">
                ·······························································
              </div>
            )}
            <div className="lg:pl-8">
              {eventReminders.map((schedule) => (
                <ReminderItem
                  key={schedule.id}
                  schedule={schedule}
                  now={now}
                  onEdit={handleEditReminder}
                  onDelete={handleDeleteReminder}
                  onSnooze={handleSnoozeReminder}
                  onDismiss={handleDismissReminder}
                />
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
