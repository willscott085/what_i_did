import { useQuery } from "@tanstack/react-query";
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
import type { ActivityCall } from "~/features/agent-activity/activity";
import { useUndoAgentCalls } from "~/features/agent-activity/mutations";
import { undoPreviewQueryOptions } from "~/features/agent-activity/queries";
import type { UndoProblem, UndoResult } from "~/features/agent-activity/undo";

/** One call, or a call and all after it. */
export type UndoRequest = { call: ActivityCall; andLater: boolean };

type Props = {
  request: UndoRequest | null;
  onClose: () => void;
};

export function UndoDrawer({ request, onClose }: Props) {
  return (
    <Drawer
      open={!!request}
      onOpenChange={(open) => !open && onClose()}
      direction="right"
    >
      <DrawerContent>
        {request && (
          <UndoForm
            key={`${request.call.id}-${request.andLater}`}
            request={request}
            onClose={onClose}
          />
        )}
      </DrawerContent>
    </Drawer>
  );
}

function UndoForm({
  request: { call, andLater },
  onClose,
}: {
  request: UndoRequest;
  onClose: () => void;
}) {
  const preview = useQuery({
    ...undoPreviewQueryOptions(call.id),
    enabled: andLater,
  });
  const { mutate: undo, isPending } = useUndoAgentCalls();
  const [outcome, setOutcome] = useState<{
    ids: string[];
    result: UndoResult;
  } | null>(null);

  const ids = andLater ? preview.data?.ids : [call.id];
  const calls = andLater ? (preview.data?.calls ?? []) : [call];
  const result = outcome?.result;

  function run(undoIds: string[], force?: string) {
    undo(
      { ids: undoIds, force },
      { onSuccess: (next) => setOutcome({ ids: undoIds, result: next }) },
    );
  }

  return (
    <>
      <DrawerHeader className="shrink-0">
        <DrawerTitle>
          {result?.status === "undone"
            ? "Undone"
            : andLater
              ? "Undo everything since here?"
              : "Undo this change?"}
        </DrawerTitle>
        <DrawerDescription>
          {!result
            ? andLater
              ? `These changes are reverted${ids ? ` (${ids.length} calls)` : ""}:`
              : "These changes are reverted:"
            : result.status === "conflict"
              ? "Nothing was changed. Something else has changed these since:"
              : result.status === "impossible"
                ? "Nothing was changed. This cannot be restored:"
                : "The changes were reverted. You can undo this undo from the list."}
        </DrawerDescription>
      </DrawerHeader>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        {!result ? (
          andLater && !preview.data ? (
            <ListStatus queries={[preview]} />
          ) : (
            <>
              {calls.map((each) => (
                <section key={each.id} className="mb-4">
                  <h3 className="text-muted-foreground text-xs break-all">
                    {each.tool} · {format(new Date(each.date), "d MMM, HH:mm")}
                  </h3>
                  <AgentCallChanges call={each} />
                </section>
              ))}
              {ids && ids.length > calls.length && (
                <p className="text-muted-foreground text-xs">
                  and {ids.length - calls.length} earlier calls
                </p>
              )}
            </>
          )
        ) : result.status === "undone" ? (
          <UndoNotes result={result} />
        ) : (
          <ul className="space-y-2 text-sm">
            {result.problems.map((problem, i) => (
              <li key={i} className="break-words">
                {describeProblem(problem)}
              </li>
            ))}
          </ul>
        )}
      </div>

      <DrawerFooter className="border-border shrink-0 border-t">
        <Button type="button" variant="outline" onClick={onClose}>
          {result ? "Close" : "Cancel"}
        </Button>
        {!result && (
          <Button
            type="button"
            variant="destructive"
            disabled={!ids || isPending}
            onClick={() => ids && run(ids)}
          >
            Undo
          </Button>
        )}
        {outcome && result?.status === "conflict" && (
          <Button
            type="button"
            variant="destructive"
            disabled={isPending}
            onClick={() => run(outcome.ids, result.token)}
          >
            Undo anyway
          </Button>
        )}
      </DrawerFooter>
    </>
  );
}

function UndoNotes({
  result: { reminders, createdTasks },
}: {
  result: Extract<UndoResult, { status: "undone" }>;
}) {
  return (
    <div className="space-y-3 text-sm">
      {reminders.length > 0 && (
        <div>
          <p>Reminders whose time had passed:</p>
          <ul className="text-muted-foreground list-disc pl-5">
            {reminders.map((reminder) => (
              <li key={reminder.id} className="break-words">
                {reminder.label ?? "untitled"}:{" "}
                {reminder.status === "dismissed"
                  ? "Dismissed"
                  : `Moved to ${format(new Date(reminder.reminderTime), "d MMM, HH:mm")}`}
              </li>
            ))}
          </ul>
        </div>
      )}
      {createdTasks.length > 0 && (
        <div>
          <p>Tasks that reminders created since. They stay:</p>
          <ul className="text-muted-foreground list-disc pl-5">
            {createdTasks.map((task) => (
              <li key={task.id} className="break-words">
                {task.title}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

const NOUNS: Record<string, string> = {
  items: "item",
  tags: "tag",
  schedules: "reminder",
  item_tags: "tag link",
  item_metadata: "keywords",
  schedule_history: "reminder history",
};

function describeProblem({
  table,
  label,
  tag,
  reason,
  columns,
}: UndoProblem) {
  const name = `"${label ?? "untitled"}"`;
  const noun = NOUNS[table] ?? table;
  const what =
    table === "items" || table === "tags"
      ? `${noun} ${name}`
      : table === "item_tags"
        ? `${noun} "${tag ?? "unknown"}" on ${name}`
        : `${noun} for ${name}`;
  const why = {
    changed: `was changed since (${columns?.join(", ").replaceAll("_", " ")}). Undoing replaces that.`,
    deleted: "was deleted since, and stays deleted.",
    gained: "was added since to something the undo removes, and goes with it.",
    "tag-deleted":
      "has a tag that was deleted since. It comes back without it.",
    "item-deleted": "has an item that was deleted since. It stays gone.",
    "parent-deleted": "belongs to something that is gone.",
    "name-taken": "cannot come back: another tag has its name now.",
  }[reason];
  return `The ${what} ${why}`;
}
