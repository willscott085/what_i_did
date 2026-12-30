import { Link } from "@tanstack/react-router";
import { clsx } from "clsx";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  BellIcon,
  GripVertical,
  LoaderCircleIcon,
  PencilIcon,
  StickyNoteIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";
import { Markdown } from "~/components/Markdown";
import { Button } from "~/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "~/components/ui/tooltip";
import {
  useDeleteNote,
  useIsGeneratingTitle,
} from "~/features/notes/mutations";
import { useIsTruncated } from "~/hooks/useIsTruncated";
import { Note } from "~/features/notes/types";

interface NoteItemProps {
  note: Note;
  isDragging?: boolean;
  onEdit?: (note: Note) => void;
  onDelete?: (noteId: string) => void;
  hideTags?: boolean;
  hasReminder?: boolean;
  dragAttributes?: React.HTMLAttributes<HTMLButtonElement>;
  dragListeners?: React.HTMLAttributes<HTMLButtonElement>;
}

export function NoteItem({
  note,
  isDragging = false,
  onEdit,
  onDelete,
  hideTags,
  hasReminder,
  dragAttributes = {},
  dragListeners = {},
}: NoteItemProps) {
  const [expanded, setExpanded] = useState(false);
  const { mutate: deleteNoteMutation } = useDeleteNote();
  const isGeneratingTitle = useIsGeneratingTitle(note);

  const noteTags = note.tags ?? [];
  const hasTitle = !!note.title;

  function handleDelete() {
    if (onDelete) {
      onDelete(note.id);
    } else {
      deleteNoteMutation(note.id);
    }
  }

  return (
    <div
      className={clsx(
        "group/task relative",
        "origin-left transition-transform duration-150 ease-out",
        isDragging && "z-10 scale-105 opacity-80",
      )}
    >
      <div className="-mr-3.5 flex min-w-0 items-start lg:mr-0 lg:gap-2">
        {/* Drag Handle */}
        <div className="flex h-11 items-center lg:h-7.5">
          <button
            type="button"
            {...dragAttributes}
            {...dragListeners}
            className="hover-show -ml-4 flex size-11 cursor-grab touch-none items-center justify-center text-(--task-drag-handle) transition-opacity group-hover/task:opacity-100 hover:text-(--task-drag-handle-hover) lg:-ml-2 lg:size-8"
            aria-label="Drag to reorder"
          >
            <GripVertical className="size-4" />
          </button>
        </div>

        {/* Note icon */}
        <div className="flex size-11 shrink-0 items-center justify-center lg:h-7.5 lg:w-auto">
          <StickyNoteIcon className="text-muted-foreground/50 size-5" />
        </div>

        {/* Content area */}
        <div className="relative flex min-w-0 grow flex-col">
          {/* First line: title (if present) or content preview */}
          <div className="flex items-center gap-2">
            {!hideTags && noteTags.length > 0 && (
              <div className="flex shrink-0 items-center gap-1 overflow-hidden">
                {noteTags.map((tag) => (
                  <NoteTagBadge key={tag.id} tag={tag} />
                ))}
              </div>
            )}
            {hasReminder && (
              <BellIcon
                className="text-muted-foreground/60 size-3.5 shrink-0"
                aria-label="Has reminder"
              />
            )}
            {isGeneratingTitle && (
              <span role="status" title="Generating a title…">
                <LoaderCircleIcon
                  className="text-muted-foreground/60 size-3.5 animate-spin"
                  aria-label="Generating a title"
                />
              </span>
            )}
            {hasTitle ? (
              <span
                className="flex h-11 min-w-0 flex-1 items-center truncate text-sm lg:h-7.5"
                title={note.title!}
              >
                {note.title}
              </span>
            ) : (
              <span className="text-muted-foreground flex h-11 min-w-0 flex-1 items-center truncate text-sm lg:h-7.5">
                {note.content}
              </span>
            )}
          </div>

          {/* Content preview below title, or expanded full content */}
          {hasTitle && note.content && (
            <div>
              {expanded ? (
                <div className="text-muted-foreground mb-1 pb-2 text-xs leading-normal break-words">
                  <Markdown className="[&_p]:m-0">{note.content}</Markdown>
                </div>
              ) : (
                <div className="text-muted-foreground mb-1 line-clamp-2 text-xs leading-normal break-words">
                  <Markdown className="[&_p]:m-0">{note.content}</Markdown>
                </div>
              )}
            </div>
          )}

          {/* When no title, expanded shows full content as markdown */}
          {!hasTitle && expanded && note.content && (
            <div className="text-muted-foreground pb-2 text-xs leading-normal break-words">
              <Markdown className="[&_p]:m-0">{note.content}</Markdown>
            </div>
          )}
        </div>

        {/* Expand/collapse toggle */}
        {note.content && (
          <div className="flex h-11 items-center lg:h-7.5">
            <button
              type="button"
              onClick={() => setExpanded(!expanded)}
              className="text-muted-foreground hover:text-foreground hover-show flex size-11 shrink-0 items-center justify-center transition-opacity group-hover/task:opacity-100 lg:size-8"
              aria-label={expanded ? "Collapse note" : "Expand note"}
            >
              {expanded ? (
                <ChevronDownIcon className="size-4" />
              ) : (
                <ChevronRightIcon className="size-4" />
              )}
            </button>
          </div>
        )}

        {/* Action buttons */}
        {onEdit && (
          <div className="flex h-11 items-center lg:h-7.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-row"
              className="hover-show group-hover/task:opacity-100"
              onClick={() => onEdit(note)}
              aria-label="Edit note"
            >
              <PencilIcon className="size-3.5" />
            </Button>
          </div>
        )}
        <div className="flex h-11 items-center lg:h-7.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-row"
            className="hover:text-destructive hover-show group-hover/task:opacity-100"
            onClick={handleDelete}
            aria-label="Delete note"
          >
            <Trash2Icon className="size-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}

function NoteTagBadge({ tag }: { tag: { id: string; name: string } }) {
  const [ref, isTruncated] = useIsTruncated<HTMLSpanElement>();

  const link = (
    <Link
      to="/tag/$tagId"
      params={{ tagId: tag.id }}
      className="bg-muted hover:bg-muted/80 inline-flex max-w-24 rounded px-1.5 py-0.5 text-[10px] leading-tight"
      onClick={(e) => e.stopPropagation()}
    >
      <span ref={ref} className="text-muted-foreground truncate">
        {tag.name}
      </span>
    </Link>
  );

  if (!isTruncated) return link;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent>{tag.name}</TooltipContent>
    </Tooltip>
  );
}
