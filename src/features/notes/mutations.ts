import {
  type QueryClient,
  useMutation,
  useMutationState,
  useQueryClient,
} from "@tanstack/react-query";
import { generateNKeysBetween } from "fractional-indexing";
import { toast } from "sonner";
import { AI_TITLE_MIN_CONTENT, notesQueryKeys } from "./consts";
import { createNote, deleteNote, reorderNotes, updateNote } from "./server";
import { processNoteWithAI } from "./ai";
import { Note } from "./types";

const AI_MUTATION_KEY = ["notes", "processWithAI"];

/** Update the cached day lists and return a function that restores them. */
async function optimisticDayUpdate(
  queryClient: QueryClient,
  update: (list: Note[], date: string) => Note[],
) {
  await queryClient.cancelQueries({ queryKey: notesQueryKeys.all });
  const previous = queryClient.getQueriesData<Note[]>({
    queryKey: notesQueryKeys.days,
  });

  for (const [key, list] of previous) {
    if (list) queryClient.setQueryData(key, update(list, String(key.at(-1))));
  }

  return () => {
    for (const [key, list] of previous) queryClient.setQueryData(key, list);
  };
}

export const useCreateNote = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: {
      content: string;
      title?: string;
      date?: string;
      tagIds?: string[];
    }) => createNote({ data: input }),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: notesQueryKeys.all });
    },
  });
};

export const useUpdateNote = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: {
      id: string;
      content?: string;
      title?: string | null;
      date?: string | null;
      tagIds?: string[];
    }) => updateNote({ data: input }),
    onSettled: (_data, _err, input) => {
      queryClient.invalidateQueries({ queryKey: notesQueryKeys.all });
      if (input.id) {
        queryClient.invalidateQueries({
          queryKey: notesQueryKeys.byId(input.id),
        });
      }
    },
  });
};

/** Move a note between days by dragging it onto the calendar. */
export const useMoveNoteToDate = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { id: string; date: string }) =>
      updateNote({ data: input }),
    onMutate: async ({ id, date }) => ({
      rollback: await optimisticDayUpdate(queryClient, (list, day) =>
        day === date ? list : list.filter((note) => note.id !== id),
      ),
    }),
    onError: (_err, _vars, ctx) => ctx?.rollback(),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: notesQueryKeys.all });
    },
  });
};

export const useReorderNotes = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (noteIds: string[]) => reorderNotes({ data: { noteIds } }),
    onMutate: async (noteIds) => {
      const newKeys = generateNKeysBetween(null, null, noteIds.length);
      const sortOrders = new Map(noteIds.map((id, i) => [id, newKeys[i]]));

      return {
        rollback: await optimisticDayUpdate(queryClient, (list) =>
          list.map((note) => ({
            ...note,
            sortOrder: sortOrders.get(note.id) ?? note.sortOrder,
          })),
        ),
      };
    },
    onError: (_err, _vars, ctx) => ctx?.rollback(),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: notesQueryKeys.all });
    },
  });
};

export const useDeleteNote = () => {
  const queryClient = useQueryClient();

  return useMutation({
    meta: { hasOwnErrorToast: true },
    mutationFn: (noteId: string) => deleteNote({ data: { noteId } }),
    onMutate: async (noteId) => {
      // Optimistically remove from all note queries
      await queryClient.cancelQueries({ queryKey: notesQueryKeys.all });

      const allQueries = queryClient.getQueriesData<{ notes: Note[] } | Note[]>(
        { queryKey: notesQueryKeys.all },
      );

      for (const [key, data] of allQueries) {
        if (Array.isArray(data)) {
          queryClient.setQueryData(
            key,
            data.filter((n: Note) => n.id !== noteId),
          );
        } else if (data && "notes" in data) {
          queryClient.setQueryData(key, {
            ...data,
            notes: data.notes.filter((n: Note) => n.id !== noteId),
          });
        }
      }

      return { allQueries };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.allQueries) {
        for (const [key, data] of ctx.allQueries) {
          queryClient.setQueryData(key, data);
        }
      }
      toast.error("Failed to delete note");
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: notesQueryKeys.all });
    },
  });
};

export const useProcessNoteWithAI = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: AI_MUTATION_KEY,
    meta: { errorMessage: "Could not generate a title for the note" },
    mutationFn: (noteId: string) => processNoteWithAI({ data: { noteId } }),
    onSuccess: (_data, noteId) => {
      queryClient.invalidateQueries({ queryKey: notesQueryKeys.all });
      queryClient.invalidateQueries({
        queryKey: notesQueryKeys.byId(noteId),
      });
    },
  });
};

/** Whether a title is being generated for the note. */
export const useIsGeneratingTitle = (note: Note) => {
  const processing = useMutationState({
    filters: { mutationKey: AI_MUTATION_KEY, status: "pending" },
    select: (mutation) => mutation.state.variables,
  });

  return (
    !note.title &&
    note.content.length > AI_TITLE_MIN_CONTENT &&
    processing.includes(note.id)
  );
};
