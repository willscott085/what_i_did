/** Stands in for a list, and its empty state, until there is data to show. */
export function ListStatus({
  queries,
}: {
  queries: { isError: boolean; data: unknown; refetch: () => unknown }[];
}) {
  const failed = queries.filter((q) => q.isError && q.data === undefined);

  return (
    <div className="text-muted-foreground py-8 text-sm lg:pl-8" role="status">
      {failed.length === 0 ? (
        <p>Loading…</p>
      ) : (
        <p>
          Could not load.{" "}
          <button
            type="button"
            className="cursor-pointer underline"
            onClick={() => failed.forEach((q) => q.refetch())}
          >
            Retry
          </button>
        </p>
      )}
    </div>
  );
}
