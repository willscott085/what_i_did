import { createIsomorphicFn } from "@tanstack/react-start";
import { format } from "date-fns";
import { getRequestTimeZone } from "./request-time-zone";
import { dateInZone } from "./time-zone";

/** The user's current date (YYYY-MM-DD), in the browser and during SSR. */
export const getToday = createIsomorphicFn()
  .server(() => dateInZone(new Date(), getRequestTimeZone() ?? "UTC"))
  .client(() => format(new Date(), "yyyy-MM-dd"));
