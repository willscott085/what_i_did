// Everything here may be text that an agent wrote: plain text, never Markdown.
import type {
  ActivityCall,
  ActivityChange,
} from "~/features/agent-activity/activity";

const VERBS = { insert: "Added", update: "Changed", delete: "Deleted" };

export function AgentCallChanges({ call }: { call: ActivityCall }) {
  return (
    <ul className="mt-2 space-y-1.5 text-sm">
      {call.changes.map((change) => (
        <li key={change.id} className="min-w-0 break-words">
          <ChangeSummary change={change} />
          {change.fields.map((field) => (
            <div
              key={field.column}
              className="text-muted-foreground line-clamp-3 pl-3 text-xs whitespace-pre-wrap"
            >
              {field.column.replaceAll("_", " ")}:{" "}
              <span className="line-through">{field.before ?? "none"}</span>
              {" → "}
              <span className="text-foreground">{field.after ?? "none"}</span>
            </div>
          ))}
        </li>
      ))}
      {call.more > 0 && (
        <li className="text-muted-foreground text-xs">
          and {call.more} more changes
        </li>
      )}
      {call.changes.length === 0 && (
        <li className="text-muted-foreground text-xs">No changes to show</li>
      )}
    </ul>
  );
}

function ChangeSummary({ change }: { change: ActivityChange }) {
  const label = (
    <span className="font-medium">{change.label ?? "untitled"}</span>
  );

  if (change.kind === "tag link") {
    const added = change.operation === "insert";
    return (
      <>
        {added ? "Added" : "Removed"} tag{" "}
        <span className="font-medium">{change.tag ?? "unknown"}</span>{" "}
        {added ? "to" : "from"} {label}
      </>
    );
  }
  const onlyReordered = change.reordered && change.fields.length === 0;
  return (
    <>
      {onlyReordered ? "Reordered" : VERBS[change.operation]}{" "}
      {change.kind === "reminder" ? "reminder for" : change.kind} {label}
    </>
  );
}
