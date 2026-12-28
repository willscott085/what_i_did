import { queryOptions } from "@tanstack/react-query";
import { schedulesQueryKeys, DEFAULT_USER_ID } from "./consts";
import { fetchSchedules, fetchSchedulesForItem } from "./server";

export function schedulesQueryOptions() {
  return queryOptions({
    queryKey: schedulesQueryKeys.all,
    queryFn: () => fetchSchedules({ data: { userId: DEFAULT_USER_ID } }),
  });
}

export function schedulesForItemQueryOptions(itemId: string) {
  return queryOptions({
    queryKey: schedulesQueryKeys.byItem(itemId),
    queryFn: () =>
      fetchSchedulesForItem({
        data: { itemId, userId: DEFAULT_USER_ID },
      }),
  });
}
