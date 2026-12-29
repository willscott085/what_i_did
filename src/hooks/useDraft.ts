import { useState } from "react";

/**
 * A form field over a saved value. It follows that value, including newer data
 * arriving later, until the user edits it.
 */
export function useDraft<T>(
  saved: T,
  isEqual: (a: T, b: T) => boolean = Object.is,
) {
  const [draft, setDraft] = useState<{ value: T }>();

  return {
    value: draft ? draft.value : saved,
    /** Whether there is an edit to save. */
    changed: !!draft && !isEqual(draft.value, saved),
    set: (next: T) =>
      setDraft(isEqual(next, saved) ? undefined : { value: next }),
    /** Follow the saved value again once `sent` is stored, unless edited since. */
    settle: (sent: T) =>
      setDraft((d) => (d && isEqual(d.value, sent) ? undefined : d)),
  };
}

export function sameIds(a: string[], b: string[]) {
  return a.length === b.length && a.every((id) => b.includes(id));
}
