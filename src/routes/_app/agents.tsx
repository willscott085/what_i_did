import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { format } from "date-fns";
import { AgentCallChanges } from "~/components/AgentCallChanges";
import { ListStatus } from "~/components/ListStatus";
import { Button } from "~/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "~/components/ui/drawer";
import { UndoDrawer, type UndoRequest } from "~/components/UndoDrawer";
import { useDeleteAgentHistory } from "~/features/agent-activity/mutations";
import {
  agentActivityQueryOptions,
  agentStatusQueryOptions,
} from "~/features/agent-activity/queries";

// No loader: times are shown in the browser's zone, so the list renders there.
export const Route = createFileRoute("/_app/agents")({
  head: () => ({
    meta: [{ title: "Agent activity - whatIdid" }],
  }),
  component: AgentActivity,
});

const when = (date: string) => format(new Date(date), "d MMM, HH:mm");

function AgentActivity() {
  const activity = useInfiniteQuery(agentActivityQueryOptions());
  const status = useQuery(agentStatusQueryOptions()).data;
  const calls = activity.data?.pages.flatMap((page) => page.calls) ?? [];
  const [undoRequest, setUndoRequest] = useState<UndoRequest | null>(null);

  return (
    <section className="py-2 lg:pl-8">
      <h2 className="text-lg font-medium">Agent activity</h2>
      <p className="text-muted-foreground mt-1 text-sm">
        Changes made by agents, kept for 30 days.
      </p>

      {status && status.reads.length > 0 && (
        <ul className="text-muted-foreground mt-3 text-xs">
          {status.reads.map((read) => (
            <li key={read.actor} className="break-all">
              {read.actor}: {read.count} reads since the app started, last{" "}
              {when(read.last)}
            </li>
          ))}
        </ul>
      )}

      {!activity.data ? (
        <ListStatus queries={[activity]} />
      ) : calls.length === 0 ? (
        <p className="text-muted-foreground mt-8 text-sm">No changes yet.</p>
      ) : (
        <ul className="mt-4">
          {calls.map((call, i) => (
            <li key={call.id} className="border-border border-b py-3">
              <div className="text-sm">
                <span className="font-medium">
                  {call.undoes ? `Undo of ${call.undoes}` : call.tool}
                </span>
                {call.undone && (
                  <span className="text-muted-foreground"> (undone)</span>
                )}
              </div>
              <div className="text-muted-foreground text-xs break-all">
                {when(call.date)} · {call.actor}
              </div>
              <AgentCallChanges call={call} />
              <div className="mt-2 flex flex-wrap gap-2">
                {!call.undone && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setUndoRequest({ call, andLater: false })}
                  >
                    Undo
                  </Button>
                )}
                {/* For the newest call this is the same as "Undo". */}
                {i > 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setUndoRequest({ call, andLater: true })}
                  >
                    Undo everything since here
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {activity.hasNextPage && (
        <Button
          variant="ghost"
          className="mt-2"
          disabled={activity.isFetchingNextPage}
          onClick={() => activity.fetchNextPage()}
        >
          Show older
        </Button>
      )}

      {status && calls.length > 0 && (
        <DeleteHistory bytes={status.bytes} maxBytes={status.maxBytes} />
      )}

      <UndoDrawer request={undoRequest} onClose={() => setUndoRequest(null)} />
    </section>
  );
}

const AGES = [
  { days: 7, label: "Older than 7 days" },
  { days: 1, label: "Older than 1 day" },
  { days: 0, label: "All of it" },
] as const;

const megabytes = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);

function DeleteHistory({
  bytes,
  maxBytes,
}: {
  bytes: number;
  maxBytes: number;
}) {
  const [age, setAge] = useState<(typeof AGES)[number] | null>(null);
  const { mutate: deleteHistory } = useDeleteAgentHistory();

  return (
    <div className="mt-8">
      <h3 className="text-sm font-medium">Delete history</h3>
      <p className="text-muted-foreground text-xs">
        {megabytes(bytes)} of {megabytes(maxBytes)} MB used
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {AGES.map((each) => (
          <Button
            key={each.days}
            variant="outline"
            size="sm"
            onClick={() => setAge(each)}
          >
            {each.label}
          </Button>
        ))}
      </div>

      <Drawer
        open={!!age}
        onOpenChange={(open) => !open && setAge(null)}
        direction="right"
      >
        <DrawerContent>
          <DrawerHeader>
            <DrawerTitle>Delete history?</DrawerTitle>
            <DrawerDescription>
              {age?.label}. Those changes can no longer be undone. Your tasks,
              notes and reminders stay as they are.
            </DrawerDescription>
          </DrawerHeader>
          <DrawerFooter className="mt-auto">
            <Button variant="outline" onClick={() => setAge(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (age) deleteHistory(age.days);
                setAge(null);
              }}
            >
              Delete
            </Button>
          </DrawerFooter>
        </DrawerContent>
      </Drawer>
    </div>
  );
}
