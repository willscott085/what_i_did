import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useAppLayout } from "~/components/AppLayoutContext";
import { DraggableList } from "~/components/DraggableTaskList";
import { ListStatus } from "~/components/ListStatus";
import { NoteItem } from "~/components/NoteItem";
import { TagMultiSelect } from "~/components/TagMultiSelect";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { useDeleteNote, useUpdateNote } from "~/features/notes/mutations";
import {
  fetchNotesQueryOptions,
  searchNotesQueryOptions,
} from "~/features/notes/queries";
import { Note } from "~/features/notes/types";
import { schedulesQueryOptions } from "~/features/schedules/queries";

export const Route = createFileRoute("/_app/notes")({
  head: () => ({
    meta: [{ title: "Notes - whatIdid" }],
  }),
  loader: async ({ context }) => {
    await Promise.all([
      context.queryClient.ensureQueryData(fetchNotesQueryOptions(1)),
      context.queryClient.ensureQueryData(schedulesQueryOptions()),
    ]);
    return null;
  },
  component: NotesView,
});

function NotesView() {
  const { handleOpenNoteDialog } = useAppLayout();

  const [page, setPage] = useState(1);
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [tagIds, setTagIds] = useState<string[]>([]);
  const tagFilter = tagIds.length > 0 ? tagIds : undefined;

  // Debounce search
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(searchQuery), 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const isSearching = debouncedQuery.length > 0;

  const pageQuery = useQuery({
    ...fetchNotesQueryOptions(page, tagFilter),
    enabled: !isSearching,
    placeholderData: keepPreviousData,
  });

  const searchQueryResult = useQuery({
    ...searchNotesQueryOptions(debouncedQuery, tagFilter),
    enabled: isSearching,
  });
  const paginatedData = pageQuery.data;
  const searchResults = searchQueryResult.data;
  const activeQuery = isSearching ? searchQueryResult : pageQuery;

  const notes: Note[] = isSearching
    ? ((searchResults as Note[]) ?? [])
    : (paginatedData?.notes ?? []);
  const totalPages = paginatedData?.totalPages ?? 1;

  const { mutate: deleteNoteMutation } = useDeleteNote();
  const { mutate: updateNoteMutation } = useUpdateNote();

  const { data: allSchedules = [] } = useQuery(schedulesQueryOptions());
  const itemsWithReminder = useMemo(
    () => new Set(allSchedules.map((s) => s.itemId)),
    [allSchedules],
  );

  function handleEdit(note: Note) {
    handleOpenNoteDialog(note);
  }

  function handleDelete(noteId: string) {
    deleteNoteMutation(noteId);
  }

  function handleDropOnDate(noteId: string, date: string) {
    updateNoteMutation({ id: noteId, date });
  }

  return (
    <div className="flex min-h-full flex-col justify-center">
      <section>
        <header className="flex items-center gap-2 lg:pl-8">
          <h2 className="text-lg font-medium">Notes</h2>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => handleOpenNoteDialog(null)}
            aria-label="Add note"
          >
            <PlusIcon className="size-5" />
          </Button>
        </header>

        {/* Search and tag filter */}
        <div className="mt-4 space-y-2 lg:pr-4 lg:pl-8">
          <Input
            type="search"
            aria-label="Search notes"
            placeholder="Search notes…"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setPage(1);
            }}
            className="max-w-sm"
          />
          <div className="max-w-sm">
            <TagMultiSelect
              selectedTagIds={tagIds}
              onChange={(ids) => {
                setTagIds(ids);
                setPage(1);
              }}
              placeholder="Filter by tag…"
              filterOnly
            />
          </div>
        </div>

        {/* Notes list */}
        <div className="mt-4">
          {!activeQuery.data ? (
            <ListStatus queries={[activeQuery]} />
          ) : notes.length > 0 ? (
            <DraggableList items={notes} onDropOnDate={handleDropOnDate}>
              {(note, isDragging, dragAttributes, dragListeners) => (
                <NoteItem
                  key={note.id}
                  note={note}
                  onEdit={handleEdit}
                  onDelete={handleDelete}
                  isDragging={isDragging}
                  dragAttributes={dragAttributes}
                  dragListeners={dragListeners}
                  hasReminder={itemsWithReminder.has(note.id)}
                />
              )}
            </DraggableList>
          ) : (
            <p className="text-muted-foreground py-8 text-sm lg:pl-8">
              {isSearching || tagFilter
                ? "No matching notes."
                : "No notes yet."}
            </p>
          )}
        </div>

        {/* Pagination */}
        {!isSearching && totalPages > 1 && (
          <div className="mt-4 flex items-center justify-center gap-2 pb-4">
            <Button
              variant="outline"
              size="sm"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
            >
              Previous
            </Button>
            <span className="text-muted-foreground text-sm">
              Page {page} of {totalPages}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        )}
      </section>
    </div>
  );
}
