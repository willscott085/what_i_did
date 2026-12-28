import { queryOptions } from "@tanstack/react-query";
import { eventsQueryKeys } from "./consts";
import { fetchEventsByTag } from "./server";

export const fetchEventsByTagQueryOptions = (tagId: string) =>
  queryOptions({
    queryKey: eventsQueryKeys.byTag(tagId),
    queryFn: () => fetchEventsByTag({ data: { tagId } }),
  });
