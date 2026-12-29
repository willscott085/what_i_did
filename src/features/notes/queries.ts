import { queryOptions } from "@tanstack/react-query";
import { notesQueryKeys } from "./consts";
import {
  fetchNote,
  fetchNotes,
  fetchNotesByTag,
  fetchNotesForDate,
  searchNotes,
} from "./server";

export const fetchNotesQueryOptions = (page = 1) =>
  queryOptions({
    queryKey: notesQueryKeys.paginated(page),
    queryFn: () => fetchNotes({ data: { page, limit: 50 } }),
  });

export const fetchNotesForDateQueryOptions = (date: string) =>
  queryOptions({
    queryKey: notesQueryKeys.byDate(date),
    queryFn: () => fetchNotesForDate({ data: { date } }),
  });

export const fetchNotesByTagQueryOptions = (tagId: string) =>
  queryOptions({
    queryKey: notesQueryKeys.byTag(tagId),
    queryFn: () => fetchNotesByTag({ data: { tagId } }),
  });

export const fetchNoteQueryOptions = (noteId: string) =>
  queryOptions({
    queryKey: notesQueryKeys.byId(noteId),
    queryFn: () => fetchNote({ data: { noteId } }),
  });

export const searchNotesQueryOptions = (query: string, tagIds?: string[]) =>
  queryOptions({
    queryKey: notesQueryKeys.search(query, tagIds),
    queryFn: () => searchNotes({ data: { query, tagIds } }),
    enabled: query.length > 0,
  });
