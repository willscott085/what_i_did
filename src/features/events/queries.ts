import { queryOptions } from "@tanstack/react-query";
import { DEFAULT_USER_ID, eventsQueryKeys } from "./consts";
import { fetchEventsByTag } from "./server";

export const fetchEventsByTagQueryOptions = (tagId: string) =>
  queryOptions({
    queryKey: eventsQueryKeys.byTag(tagId),
    queryFn: () =>
      fetchEventsByTag({ data: { userId: DEFAULT_USER_ID, tagId } }),
  });
