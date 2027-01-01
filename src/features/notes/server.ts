import { createServerFn } from "@tanstack/react-start";
import z from "zod";
import { db } from "~/db";
import {
  NOTE_CONTENT_MAX,
  idString,
  isoDate,
  tagIdList,
} from "~/utils/validation";
import * as operations from "./operations";

// ─── List & Fetch ────────────────────────────────────────────────────

export const fetchNotes = createServerFn({ method: "GET" })
  .validator(
    z.object({
      page: z.number().int().min(1).default(1),
      limit: z.number().int().min(1).max(100).default(50),
      tagIds: tagIdList.optional(),
    }),
  )
  .handler(({ data }) => operations.fetchNotes(db, data));

export const fetchNotesForDate = createServerFn({ method: "GET" })
  .validator(
    z.object({
      date: isoDate,
    }),
  )
  .handler(({ data }) => operations.fetchNotesForDate(db, data));

export const fetchNotesByTag = createServerFn({ method: "GET" })
  .validator(
    z.object({
      tagId: idString,
    }),
  )
  .handler(({ data }) => operations.fetchNotesByTag(db, data));

export const fetchNote = createServerFn({ method: "GET" })
  .validator(
    z.object({
      noteId: idString,
    }),
  )
  .handler(({ data }) => operations.fetchNote(db, data));

// ─── Create ──────────────────────────────────────────────────────────

export const createNote = createServerFn({ method: "POST" })
  .validator(
    z.object({
      content: z.string().min(1).max(NOTE_CONTENT_MAX),
      title: z.string().max(255).optional(),
      date: isoDate.optional(),
      tagIds: tagIdList.optional(),
    }),
  )
  .handler(({ data }) => operations.createNote(db, data));

// ─── Update ──────────────────────────────────────────────────────────

export const updateNote = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id: idString,
      content: z.string().min(1).optional(),
      title: z.string().max(255).or(z.null()).optional(),
      date: isoDate.or(z.null()).optional(),
      tagIds: tagIdList.optional(),
    }),
  )
  .handler(({ data }) => operations.updateNote(db, data));

// ─── Reorder ─────────────────────────────────────────────────────────

export const reorderNotes = createServerFn({ method: "POST" })
  .validator(
    z.object({
      noteIds: z.array(idString).min(1).max(10_000),
    }),
  )
  .handler(({ data }) => operations.reorderNotes(db, data));

// ─── Delete ──────────────────────────────────────────────────────────

export const deleteNote = createServerFn({ method: "POST" })
  .validator(
    z.object({
      noteId: idString,
    }),
  )
  .handler(({ data }) => operations.deleteNote(db, data));

// ─── Search ──────────────────────────────────────────────────────────

export const searchNotes = createServerFn({ method: "GET" })
  .validator(
    z.object({
      query: z.string().min(1).max(1000),
      tagIds: tagIdList.optional(),
    }),
  )
  .handler(({ data }) => operations.searchNotes(db, data));
