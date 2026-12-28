export const tasksQueryKeys = {
  all: ["tasks"] as const,
  byId: (id: string) => ["tasks", id] as const,
  subtasks: (parentId: string) => ["tasks", parentId, "subtasks"] as const,
  byDate: (date: string) => ["tasks", "byDate", date] as const,
  backlog: ["tasks", "backlog"] as const,
  byTag: (tagId: string) => ["tasks", "byTag", tagId] as const,
};
