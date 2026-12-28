import { TagSummary } from "~/features/items/types";

export type Event = {
  id: string;
  title: string;
  content: string | null;
  date: string | null;
  sortOrder: string;
  userId: string;
  dateCreated: string;
  dateUpdated: string;
  tags: TagSummary[];
};
