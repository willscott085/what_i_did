import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { tagsQueryKeys } from "./consts";
import { fetchTagsQueryOptions } from "./queries";
import { createTag, deleteTag, updateTag } from "./server";
import { Tag } from "./types";
import { notesQueryKeys } from "~/features/notes/consts";
import { tasksQueryKeys } from "~/features/tasks/consts";

export const useCreateTag = () => {
  const queryClient = useQueryClient();
  const queryKey = fetchTagsQueryOptions().queryKey;

  return useMutation({
    mutationFn: (input: { name: string; color?: string }) =>
      createTag({ data: input }),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey });

      const prev = queryClient.getQueryData<Tag[]>(queryKey);

      if (prev?.some((t) => t.name === input.name)) {
        // The server returns this tag, unarchived, instead of a new one.
        queryClient.setQueryData<Tag[]>(
          queryKey,
          prev.map((t) =>
            t.name === input.name ? { ...t, dateArchived: null } : t,
          ),
        );
      } else if (prev) {
        const optimistic: Tag = {
          id: `tag_optimistic_${Date.now()}`,
          name: input.name,
          description: null,
          color: input.color ?? null,
          datePinned: null,
          dateArchived: null,
          userId: "1",
          dateCreated: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        queryClient.setQueryData<Tag[]>(queryKey, [...prev, optimistic]);
      }

      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) {
        queryClient.setQueryData(queryKey, ctx.prev);
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: tagsQueryKeys.all });
    },
  });
};

export const useUpdateTag = () => {
  const queryClient = useQueryClient();
  const queryKey = fetchTagsQueryOptions().queryKey;

  return useMutation({
    meta: { hasOwnErrorToast: true },
    // One at a time, so that the last change is the one that is kept.
    scope: { id: "update-tag" },
    mutationFn: (input: {
      id: string;
      name?: string;
      description?: string | null;
      color?: string;
      pinned?: boolean;
      archived?: boolean;
    }) => updateTag({ data: input }),
    onMutate: async (input) => {
      const byTagKey = tasksQueryKeys.byTag(input.id);
      await queryClient.cancelQueries({ queryKey });
      await queryClient.cancelQueries({ queryKey: byTagKey });

      const prev = queryClient.getQueryData<Tag[]>(queryKey);
      const prevByTag = queryClient.getQueryData<{
        tag: { name: string; description: string | null } | null;
        tasks: unknown[];
      }>(byTagKey);

      const { id: _, pinned, archived, ...fields } = input;
      const now = new Date().toISOString();
      const patch: Partial<Tag> = {
        ...fields,
        ...(pinned !== undefined && { datePinned: pinned ? now : null }),
        ...(archived !== undefined && { dateArchived: archived ? now : null }),
      };

      if (prev) {
        queryClient.setQueryData<Tag[]>(
          queryKey,
          prev.map((t) => (t.id === input.id ? { ...t, ...patch } : t)),
        );
      }

      if (prevByTag?.tag) {
        queryClient.setQueryData(byTagKey, {
          ...prevByTag,
          tag: {
            ...prevByTag.tag,
            ...(patch.name !== undefined && { name: patch.name }),
            ...(patch.description !== undefined && {
              description: patch.description,
            }),
          },
        });
      }

      return { prev, prevByTag, byTagKey };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) {
        queryClient.setQueryData(queryKey, ctx.prev);
      }
      if (ctx?.prevByTag) {
        queryClient.setQueryData(ctx.byTagKey, ctx.prevByTag);
      }
      toast.error("Failed to update tag");
    },
    onSettled: (_data, _err, input) => {
      queryClient.invalidateQueries({ queryKey: tagsQueryKeys.all });
      queryClient.invalidateQueries({
        queryKey: tasksQueryKeys.byTag(input.id),
      });
    },
  });
};

export const useDeleteTag = () => {
  const queryClient = useQueryClient();
  const queryKey = fetchTagsQueryOptions().queryKey;

  return useMutation({
    mutationFn: (id: string) => deleteTag({ data: { id } }),
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey });

      const prev = queryClient.getQueryData<Tag[]>(queryKey);

      if (prev) {
        queryClient.setQueryData<Tag[]>(
          queryKey,
          prev.filter((t) => t.id !== id),
        );
      }

      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) {
        queryClient.setQueryData(queryKey, ctx.prev);
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: tagsQueryKeys.all });
      // The items that had the tag show it until they are fetched again.
      queryClient.invalidateQueries({ queryKey: tasksQueryKeys.all });
      queryClient.invalidateQueries({ queryKey: notesQueryKeys.all });
    },
  });
};
