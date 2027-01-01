/**
 * Who has read what is stored, for the activity page: the journal holds only
 * changes. In memory, so it starts again with the app.
 */
const reads = new Map<string, { count: number; last: string }>();

export function recordRead(actor: string) {
  const count = (reads.get(actor)?.count ?? 0) + 1;
  reads.set(actor, { count, last: new Date().toISOString() });
}

export function readsByClient() {
  return [...reads].map(([actor, read]) => ({ actor, ...read }));
}
