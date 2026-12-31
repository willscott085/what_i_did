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
import {
  useCreateNote,
  useProcessNoteWithAI,
  useUpdateNote,
} from "~/features/notes/mutations";
import { fetchNoteQueryOptions } from "~/features/notes/queries";
import { Note } from "~/features/notes/types";
import { sameIds, useDraft } from "~/hooks/useDraft";

interface NoteDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  note?: Note | null;
  defaultDate?: string;
  defaultTagIds?: string[];
}

export function NoteDialog({
  open,
  onOpenChange,
  note,
  defaultDate,
  defaultTagIds,
}: NoteDialogProps) {
  const { data: noteWithRelations, isError } = useQuery({
    ...fetchNoteQueryOptions(note?.id ?? ""),
    enabled: open && !!note?.id,
    staleTime: 0,
  });

  const resolvedNote = note?.id
    ? (noteWithRelations ??
      (isError
        ? {
            ...note,
            tags: note.tags.map((t) => ({
              ...t,
              description: null,
              color: null,
              datePinned: null,
              dateArchived: null,
              userId: "1",
              dateCreated: note.dateCreated,
              updatedAt: note.dateCreated,
            })),
            metadata: null,
          }
        : null))
    : null;

  const formKey = `${open}-${note?.id ?? "new"}-${resolvedNote?.id ?? "pending"}`;

  return (
    <Drawer open={open} onOpenChange={onOpenChange} direction="right">
      <DrawerContent>
        {note?.id && !resolvedNote ? (
          // Never the empty form: submitting it would create a second note.
          <DrawerHeader>
            <DrawerTitle>
              {noteWithRelations === null ? "Note not found" : "Loading…"}
            </DrawerTitle>
          </DrawerHeader>
        ) : (
          <NoteDialogForm
            key={formKey}
            note={resolvedNote}
            defaultDate={defaultDate}
            defaultTagIds={defaultTagIds}
            onOpenChange={onOpenChange}
          />
        )}
      </DrawerContent>
    </Drawer>
  );
}

function NoteDialogForm({
  note,
  defaultDate,
  defaultTagIds,
  onOpenChange,
}: {
  note?: {
    id: string;
    content: string;
    title: string | null;
    date: string | null;
    tags: { id: string; name: string }[];
  } | null;
  defaultDate?: string;
  defaultTagIds?: string[];
  onOpenChange: (open: boolean) => void;
}) {
  const isEditing = !!note;

  const content = useDraft(note?.content ?? "");
  const title = useDraft(note?.title ?? "");
  const date = useDraft(note?.date ?? defaultDate ?? "");
  const tagIds = useDraft(
    note?.tags?.map((t) => t.id) ?? defaultTagIds ?? [],
    sameIds,
  );

  const { mutateAsync: createNote, isPending: isCreating } = useCreateNote();
  const { mutateAsync: updateNote, isPending: isUpdating } = useUpdateNote();
  const { mutate: triggerAI } = useProcessNoteWithAI();

  const schedulesSectionRef = useRef<ItemSchedulesSectionHandle>(null);

  const isPending = isCreating || isUpdating;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!content.value.trim()) return;

    try {
      if (isEditing && note) {
        // Only what was edited: the rest may have changed since it was loaded.
        const changes = {
          ...(content.changed && { content: content.value.trim() }),
          ...(title.changed && { title: title.value.trim() || null }),
          ...(date.changed && { date: date.value || null }),
          ...(tagIds.changed && { tagIds: tagIds.value }),
        };
        if (Object.keys(changes).length > 0) {
          await updateNote({ id: note.id, ...changes });
        }

        // Re-trigger AI if content changed and title was AI-generated (user didn't set one)
        if (content.changed && !title.value.trim()) {
          triggerAI(note.id);
        }

        // Persist any in-progress reminder the user typed but didn't
        // explicitly click "Add reminder" for.
        await schedulesSectionRef.current?.commitPending();
      } else {
        const result = await createNote({
          content: content.value.trim(),
          title: title.value.trim() || undefined,
          date: date.value || undefined,
          tagIds: tagIds.value.length > 0 ? tagIds.value : undefined,
        });

        // Fire-and-forget AI processing — only when no title is set
        if (result?.id && !title.value.trim()) {
          triggerAI(result.id);
        }
      }
    } catch {
      // The error toast is global; stay open so nothing typed is lost.
      return;
    }

    onOpenChange(false);
  }

  return (
    <>
      <DrawerHeader className="shrink-0">
        <DrawerTitle>{isEditing ? "Edit Note" : "New Note"}</DrawerTitle>
      </DrawerHeader>

      <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        <div className="scrollbar-hide flex flex-1 flex-col justify-center overflow-x-hidden overflow-y-auto">
          <div className="space-y-4 pb-16">
            {/* Content */}
            <div className="space-y-1.5 px-4">
              <Label htmlFor="note-content">Content</Label>
              <MarkdownEditor
                id="note-content"
                value={content.value}
                onChange={content.set}
                placeholder="Jot something down…"
                autoFocus
              />
            </div>

            {/* Title */}
            <div className="space-y-1.5 px-4">
              <Label htmlFor="note-title">Title</Label>
              <Input
                id="note-title"
                type="text"
                placeholder="AI will generate a title"
                value={title.value}
                onChange={(e) => title.set(e.target.value)}
                spellCheck
              />
            </div>

            {/* Date */}
            <div className="space-y-1.5 px-4">
              <div className="flex items-center justify-between">
                <Label htmlFor="note-date">Date</Label>
                {date.value && (
                  <button
                    type="button"
                    className="cursor-pointer text-xs text-blue-500 hover:text-blue-600"
                    onClick={() => date.set("")}
                  >
                    Clear
                  </button>
                )}
              </div>
              <DateTimePicker
                id="note-date"
                mode="date"
                value={date.value}
                onChange={date.set}
                placeholder="No date"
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

            {/* Reminders (only in edit mode — schedules attach to existing items) */}
            {isEditing && note && (
              <div className="space-y-1.5 px-4">
                <ItemSchedulesSection
                  ref={schedulesSectionRef}
                  itemId={note.id}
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
          <Button type="submit" disabled={isPending || !content.value.trim()}>
            {isEditing ? "Save" : "Create"}
          </Button>
        </DrawerFooter>
      </form>
    </>
  );
}
