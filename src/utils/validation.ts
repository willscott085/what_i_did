import z from "zod";

export const TEXT_MAX = 1000;
/** Bounds a request. Also keeps notes well under Postgres' tsvector limit. */
export const NOTE_CONTENT_MAX = 500_000;

export const idString = z.string().min(1).max(255);

export const titleString = z.string().min(1).max(255);

/** A calendar date that exists, as YYYY-MM-DD. */
export const isoDate = z.string().date();

/**
 * A UTC datetime, stored the way `toISOString` writes it: the scheduler
 * compares these as text.
 */
export const isoDatetime = z
  .string()
  .datetime()
  .transform((value) => new Date(value).toISOString());

export const tagIdList = z.array(idString).max(1000);
