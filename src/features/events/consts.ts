export const DEFAULT_USER_ID = "1";

export const eventsQueryKeys = {
  all: ["events"] as const,
  byTag: (tagId: string) => ["events", "byTag", tagId] as const,
};
