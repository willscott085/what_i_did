import { MutationCache, QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

declare module "@tanstack/react-query" {
  interface Register {
    mutationMeta: {
      errorMessage?: string;
      /** The mutation or its caller already reports failures. */
      hasOwnErrorToast?: boolean;
    };
  }
}

export function createQueryClient() {
  const queryClient: QueryClient = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        // `_app.tsx` refreshes on focus, and handles the date rollover there.
        refetchOnWindowFocus: false,
      },
    },
    mutationCache: new MutationCache({
      onError: (error, _variables, _context, mutation) => {
        if (mutation.meta?.hasOwnErrorToast) return;
        toast.error(mutation.meta?.errorMessage ?? "Failed to save changes", {
          description: error.message,
        });
      },
      // A write can change other features' data (deleting a task removes its
      // reminders): refetch whatever it did not invalidate when next shown.
      onSettled: () => {
        void queryClient.invalidateQueries({ refetchType: "none" });
      },
    }),
  });

  return queryClient;
}
