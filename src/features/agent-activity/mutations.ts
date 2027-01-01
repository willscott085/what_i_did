import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { deleteAgentHistory, undoAgentCalls } from "./server";

export const useUndoAgentCalls = () => {
  const queryClient = useQueryClient();

  return useMutation({
    meta: { errorMessage: "Could not undo" },
    mutationFn: (input: { ids: string[]; force?: string }) =>
      undoAgentCalls({ data: input }),
    // An undo can change anything. After a failure, the history has moved on.
    onSettled: () => queryClient.invalidateQueries(),
  });
};

export const useDeleteAgentHistory = () => {
  const queryClient = useQueryClient();

  return useMutation({
    meta: { errorMessage: "Could not delete the history" },
    mutationFn: (olderThanDays: 0 | 1 | 7) =>
      deleteAgentHistory({ data: { olderThanDays } }),
    onSuccess: ({ deleted }) => {
      toast.success(`Deleted ${deleted} change${deleted === 1 ? "" : "s"}`);
    },
    onSettled: () => queryClient.invalidateQueries(),
  });
};
