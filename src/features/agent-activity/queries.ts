import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { agentActivityQueryKeys } from "./consts";
import {
  fetchAgentActivity,
  fetchAgentStatus,
  fetchUndoPreview,
} from "./server";

export const agentActivityQueryOptions = () =>
  infiniteQueryOptions({
    queryKey: [...agentActivityQueryKeys.all, "calls"],
    queryFn: ({ pageParam }) =>
      fetchAgentActivity({ data: { before: pageParam } }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (page) => page.nextBefore ?? undefined,
  });

export const agentStatusQueryOptions = () =>
  queryOptions({
    queryKey: [...agentActivityQueryKeys.all, "status"],
    queryFn: () => fetchAgentStatus(),
  });

/** Always fresh: it is what the owner confirms. */
export const undoPreviewQueryOptions = (since: string) =>
  queryOptions({
    queryKey: [...agentActivityQueryKeys.all, "preview", since],
    queryFn: () => fetchUndoPreview({ data: { since } }),
    staleTime: 0,
    gcTime: 0,
  });
