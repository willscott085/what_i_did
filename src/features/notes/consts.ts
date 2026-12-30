/** Shorter notes show their content instead of an AI title. */
export const AI_TITLE_MIN_CONTENT = 80;

export const notesQueryKeys = {
  all: ["notes"] as const,
  byId: (id: string) => ["notes", id] as const,
  days: ["notes", "byDate"] as const,
  byDate: (date: string) => ["notes", "byDate", date] as const,
  byTag: (tagId: string) => ["notes", "byTag", tagId] as const,
  search: (query: string, tagIds?: string[]) =>
    [
      "notes",
      "search",
      query,
      ...(tagIds ? [tagIds.slice().sort()] : []),
    ] as const,
  paginated: (page: number, tagIds?: string[]) =>
    [
      "notes",
      "paginated",
      page,
      ...(tagIds ? [tagIds.slice().sort()] : []),
    ] as const,
};
