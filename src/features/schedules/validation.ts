import { RRule } from "rrule";
import z from "zod";

const FREQUENCIES = [RRule.DAILY, RRule.WEEKLY, RRule.MONTHLY, RRule.YEARLY];

/** The rule parts `buildRRule` writes. */
const PARTS = ["freq", "interval", "byweekday", "until", "count"];

function isSupportedRule(value: string): boolean {
  try {
    const options = RRule.parseString(value);
    const { freq, interval = 1, count } = options;
    RRule.fromString(value);

    return (
      Object.keys(options).every((part) => PARTS.includes(part)) &&
      freq !== undefined &&
      FREQUENCIES.includes(freq) &&
      Number.isInteger(interval) &&
      interval >= 1 &&
      interval <= 1000 &&
      (count == null || (Number.isInteger(count) && count >= 1))
    );
  } catch {
    return false;
  }
}

export const rruleString = z.string().max(255).refine(isSupportedRule, {
  message: "Must be a daily, weekly, monthly or yearly RRULE",
});

/** Push services of Chrome, Firefox, Safari and Edge, and their subdomains. */
const PUSH_SERVICES = [
  "fcm.googleapis.com",
  "jmt17.google.com", // some Chrome builds use it instead of FCM
  "push.services.mozilla.com",
  "push.apple.com",
  "notify.windows.com",
];

/**
 * web-push picks the host with `url.parse`, which disagrees with `new URL` on
 * other spellings and could send the request somewhere else.
 */
const PLAIN_HTTPS_HOST = /^https:\/\/[a-z0-9.-]+(:\d+)?([/?#]|$)/i;

function isPushServiceUrl(value: string): boolean {
  if (!PLAIN_HTTPS_HOST.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    url.port === "" &&
    PUSH_SERVICES.some(
      (host) => url.hostname === host || url.hostname.endsWith(`.${host}`),
    )
  );
}

/** The server sends requests here, so it must not be an arbitrary URL. */
export const pushEndpoint = z.string().max(4096).refine(isPushServiceUrl, {
  message: "Must be the https URL of a known push service",
});
