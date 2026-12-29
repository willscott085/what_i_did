import { DrizzleQueryError } from "drizzle-orm";

const POSTGRES_FIELDS = [
  "code",
  "severity",
  "schema_name",
  "table_name",
  "column_name",
  "constraint_name",
];

/**
 * A copy of a database error that is safe to log: Drizzle puts the query
 * parameters in the message, and Postgres quotes row values in `detail`.
 * Other errors are returned unchanged.
 */
export function redactDbError(err: unknown): unknown {
  if (err instanceof DrizzleQueryError) {
    const safe = copyError(err, `Failed query: ${err.query}`);
    safe.cause = redactDbError(err.cause);
    return safe;
  }

  if (err instanceof Error && "severity" in err && "code" in err) {
    // Class 22 (data exception) messages quote the rejected value.
    const quotesValue = String(err.code).startsWith("22");
    const safe = copyError(err, quotesValue ? "Invalid value" : err.message);
    for (const [name, value] of Object.entries(err)) {
      if (POSTGRES_FIELDS.includes(name))
        Object.assign(safe, { [name]: value });
    }
    return safe;
  }

  return err;
}

function copyError(err: Error, message: string): Error {
  const safe = new Error(message);
  // The stack starts with the original message.
  const start = err.stack?.indexOf(err.message) ?? -1;
  const frames = start < 0 ? "" : err.stack!.slice(start + err.message.length);
  safe.stack = `${err.name}: ${message}${frames}`;
  return safe;
}
