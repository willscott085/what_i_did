import { queryOptions } from "@tanstack/react-query";
import { schedulesQueryKeys } from "./consts";
import { fetchSchedules, fetchSchedulesForItem } from "./server";

export function schedulesQueryOptions() {
  return queryOptions({
    queryKey: schedulesQueryKeys.all,
    queryFn: () => fetchSchedules(),
  });
}

export function schedulesForItemQueryOptions(itemId: string) {
  return queryOptions({
    queryKey: schedulesQueryKeys.byItem(itemId),
    queryFn: () =>
      fetchSchedulesForItem({
        data: { itemId },
      }),
  });
}
