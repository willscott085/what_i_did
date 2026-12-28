import { TagSummary } from "~/features/items/types";

export type Note = {
  id: string;
  content: string;
  title: string | null;
  date: string | null;
  sortOrder: string;
  userId: string;
  dateCreated: string;
  dateUpdated: string;
  tags: TagSummary[];
};

export type PaginatedNotes = {
  notes: Note[];
  total: number;
  page: number;
  totalPages: number;
};
