import { queryOptions } from "@tanstack/react-query";
import { tagsQueryKeys } from "./consts";
import { fetchTags } from "./server";

export const fetchTagsQueryOptions = () =>
  queryOptions({
    queryKey: [...tagsQueryKeys.all],
    queryFn: () => fetchTags(),
  });
