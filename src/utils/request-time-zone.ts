import { getCookie } from "@tanstack/react-start/server";
import { isTimeZone, TIME_ZONE_COOKIE } from "./time-zone";

/** Zone of the browser behind the current request, or null when unknown. */
export function getRequestTimeZone(): string | null {
  const value = getCookie(TIME_ZONE_COOKIE);
  return value && isTimeZone(value) ? value : null;
}
