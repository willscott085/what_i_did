import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor, act } from "@testing-library/react";
import { vi, describe, it, expect, beforeEach } from "vitest";
import { createElement, type ReactNode } from "react";
import {
  useCreateNote,
  useDeleteNote,
  useIsGeneratingTitle,
  useMoveNoteToDate,
  useProcessNoteWithAI,
  useReorderNotes,
  useUpdateNote,
} from "./mutations";
import { notesQueryKeys } from "./consts";
import { Note, PaginatedNotes } from "./types";

vi.mock("./server", () => ({
  createNote: vi.fn(),
  updateNote: vi.fn(),
  deleteNote: vi.fn(),
  reorderNotes: vi.fn(),
}));

vi.mock("./ai", () => ({ processNoteWithAI: vi.fn() }));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

import { processNoteWithAI } from "./ai";
import { createNote, deleteNote, reorderNotes, updateNote } from "./server";
import { toast } from "sonner";

const mockedCreateNote = vi.mocked(createNote);
const mockedUpdateNote = vi.mocked(updateNote);
const mockedDeleteNote = vi.mocked(deleteNote);

function makeFakeNote(overrides: Partial<Note> = {}): Note {
  return {
    id: "nte_1",
    content: "Some note content",
    title: "Test Note",
    date: "2026-04-19",
    sortOrder: "a0",
    userId: "1",
    dateCreated: "2026-01-01T00:00:00Z",
    dateUpdated: "2026-01-01T00:00:00Z",
    tags: [],
    ...overrides,
  };
}

let queryClient: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: queryClient }, children);
}

function seedPaginatedNotes(notes: Note[]) {
  const data: PaginatedNotes = {
    notes,
    total: notes.length,
    page: 1,
    totalPages: 1,
  };
  queryClient.setQueryData(notesQueryKeys.paginated(1), data);
}

function seedDateNotes(date: string, notes: Note[]) {
  queryClient.setQueryData(notesQueryKeys.byDate(date), notes);
}

function getPaginatedNotes(): PaginatedNotes | undefined {
  return queryClient.getQueryData<PaginatedNotes>(notesQueryKeys.paginated(1));
}

function getDateNotes(date: string): Note[] | undefined {
  return queryClient.getQueryData<Note[]>(notesQueryKeys.byDate(date));
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { retry: false },
    },
  });
  vi.clearAllMocks();
});

// ─── useCreateNote ───────────────────────────────────────────────────

describe("useCreateNote", () => {
  it("should call createNote with correct input", async () => {
    mockedCreateNote.mockResolvedValue({ id: "nte_new" } as never);

    const { result } = renderHook(() => useCreateNote(), { wrapper });

    act(() => {
      result.current.mutate({ content: "New note", title: "Title" });
    });

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockedCreateNote).toHaveBeenCalledWith({
      data: { content: "New note", title: "Title" },
    });
  });

  it("should invalidate note queries on success", async () => {
    seedPaginatedNotes([makeFakeNote()]);
    mockedCreateNote.mockResolvedValue({ id: "nte_new" } as never);
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHook(() => useCreateNote(), { wrapper });

    act(() => {
      result.current.mutate({ content: "New note" });
    });

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: notesQueryKeys.all,
    });
  });
});

// ─── useUpdateNote ───────────────────────────────────────────────────

describe("useUpdateNote", () => {
  it("should call updateNote with correct input", async () => {
    mockedUpdateNote.mockResolvedValue(undefined as never);

    const { result } = renderHook(() => useUpdateNote(), { wrapper });

    act(() => {
      result.current.mutate({ id: "nte_1", content: "Updated content" });
    });

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockedUpdateNote).toHaveBeenCalledWith({
      data: { id: "nte_1", content: "Updated content" },
    });
  });

  it("should invalidate all notes and byId queries on settle", async () => {
    mockedUpdateNote.mockResolvedValue(undefined as never);
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHook(() => useUpdateNote(), { wrapper });

    act(() => {
      result.current.mutate({ id: "nte_1", title: "New title" });
    });

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: notesQueryKeys.all,
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: notesQueryKeys.byId("nte_1"),
    });
  });

  it("should support updating date to null", async () => {
    mockedUpdateNote.mockResolvedValue(undefined as never);

    const { result } = renderHook(() => useUpdateNote(), { wrapper });

    act(() => {
      result.current.mutate({ id: "nte_1", date: null });
    });

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockedUpdateNote).toHaveBeenCalledWith({
      data: { id: "nte_1", date: null },
    });
  });
});

// ─── useDeleteNote ───────────────────────────────────────────────────

describe("useDeleteNote", () => {
  it("should optimistically remove note from paginated cache", async () => {
    const notes = [
      makeFakeNote(),
      makeFakeNote({ id: "nte_2", title: "Second" }),
    ];
    seedPaginatedNotes(notes);
    mockedDeleteNote.mockResolvedValue(undefined as never);

    const { result } = renderHook(() => useDeleteNote(), { wrapper });

    act(() => {
      result.current.mutate("nte_1");
    });

    await waitFor(() => {
      const data = getPaginatedNotes();
      expect(data?.notes).toHaveLength(1);
      expect(data?.notes[0]?.id).toBe("nte_2");
    });
  });

  it("should optimistically remove note from date cache", async () => {
    const notes = [makeFakeNote({ date: "2026-04-19" })];
    seedDateNotes("2026-04-19", notes);
    mockedDeleteNote.mockResolvedValue(undefined as never);

    const { result } = renderHook(() => useDeleteNote(), { wrapper });

    act(() => {
      result.current.mutate("nte_1");
    });

    await waitFor(() => {
      const data = getDateNotes("2026-04-19");
      expect(data).toHaveLength(0);
    });
  });

  it("should rollback on error and show toast", async () => {
    const notes = [makeFakeNote()];
    seedPaginatedNotes(notes);
    mockedDeleteNote.mockRejectedValue(new Error("Server error"));

    const { result } = renderHook(() => useDeleteNote(), { wrapper });

    act(() => {
      result.current.mutate("nte_1");
    });

    // After error, data rolls back
    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    });

    const data = getPaginatedNotes();
    expect(data?.notes).toHaveLength(1);
    expect(data?.notes[0]?.id).toBe("nte_1");

    expect(toast.error).toHaveBeenCalledWith("Failed to delete note");
  });

  it("should call deleteNote with correct input", async () => {
    seedPaginatedNotes([]);
    mockedDeleteNote.mockResolvedValue(undefined as never);

    const { result } = renderHook(() => useDeleteNote(), { wrapper });

    act(() => {
      result.current.mutate("nte_1");
    });

    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(mockedDeleteNote).toHaveBeenCalledWith({
      data: { noteId: "nte_1" },
    });
  });
});

describe("day list order", () => {
  const DAY = "2026-04-19";
  const read = (date = DAY) =>
    queryClient.getQueryData<Note[]>(notesQueryKeys.byDate(date));

  beforeEach(() => {
    seedDateNotes(DAY, [
      makeFakeNote({ id: "a", sortOrder: "a0" }),
      makeFakeNote({ id: "b", sortOrder: "a1" }),
    ]);
    seedDateNotes("2026-04-20", [makeFakeNote({ id: "c", sortOrder: "a5" })]);
  });

  it("reorders at once, and restores the order on failure", async () => {
    let fail = (_: Error) => {};
    vi.mocked(reorderNotes).mockReturnValue(
      new Promise((_, reject) => (fail = reject)) as never,
    );
    const { result } = renderHook(() => useReorderNotes(), { wrapper });

    act(() => result.current.mutate(["b", "a"]));
    await waitFor(() =>
      expect(read()?.map((n) => [n.id, n.sortOrder])).toEqual([
        ["a", "a1"],
        ["b", "a0"],
      ]),
    );
    expect(read("2026-04-20")?.[0].sortOrder).toBe("a5");

    act(() => fail(new Error("offline")));
    await waitFor(() =>
      expect(read()?.map((n) => n.sortOrder)).toEqual(["a0", "a1"]),
    );
  });

  it("takes a moved note off its day, and restores it on failure", async () => {
    let fail = (_: Error) => {};
    mockedUpdateNote.mockReturnValue(
      new Promise((_, reject) => (fail = reject)) as never,
    );
    const { result } = renderHook(() => useMoveNoteToDate(), { wrapper });

    act(() => result.current.mutate({ id: "a", date: "2026-04-20" }));
    await waitFor(() => expect(read()?.map((n) => n.id)).toEqual(["b"]));

    act(() => fail(new Error("offline")));
    await waitFor(() => expect(read()?.map((n) => n.id)).toEqual(["a", "b"]));
  });
});

describe("useIsGeneratingTitle", () => {
  it.each([
    ["a long note without a title", {}, true],
    ["a note with a title", { title: "Mine" }, false],
    ["a note too short for a title", { content: "Short" }, false],
    ["another note", { id: "nte_2" }, false],
  ])("is right for %s", async (_name, overrides, expected) => {
    vi.mocked(processNoteWithAI).mockReturnValue(
      new Promise(() => {}) as never,
    );
    const note = makeFakeNote({
      title: "",
      content: "x".repeat(81),
      ...overrides,
    });
    const { result } = renderHook(
      () => ({
        process: useProcessNoteWithAI(),
        generating: useIsGeneratingTitle(note),
      }),
      { wrapper },
    );
    expect(result.current.generating).toBe(false);

    act(() => result.current.process.mutate("nte_1"));
    await waitFor(() => expect(result.current.process.isPending).toBe(true));
    await waitFor(() => expect(result.current.generating).toBe(expected));
  });
});
