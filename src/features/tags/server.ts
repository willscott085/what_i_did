import { createServerFn } from "@tanstack/react-start";
import z from "zod";
import { db } from "~/db";
import { idString } from "~/utils/validation";
import * as operations from "./operations";

export const fetchTags = createServerFn({ method: "GET" }).handler(() =>
  operations.fetchTags(db),
);

export const createTag = createServerFn({ method: "POST" })
  .validator(
    z.object({
      name: z.string().min(1).max(50),
      description: z.string().max(500).optional(),
      color: z.string().max(50).optional(),
    }),
  )
  .handler(({ data }) => operations.createTag(db, data));

export const updateTag = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id: idString,
      name: z.string().min(1).max(50).optional(),
      description: z.string().max(500).optional().nullable(),
      color: z.string().max(50).optional(),
      pinned: z.boolean().optional(),
      archived: z.boolean().optional(),
    }),
  )
  .handler(({ data }) => operations.updateTag(db, data));

export const deleteTag = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id: idString,
    }),
  )
  .handler(({ data }) => operations.deleteTag(db, data));
