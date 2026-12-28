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
