import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { fetchTagsQueryOptions } from "~/features/tags/queries";
import type { Tag } from "~/features/tags/types";

/**
 * Pinned tags in the desktop navigation, in the order they were pinned. An
 * archived tag keeps its pin, and returns here when it is unarchived.
 */
export function PinnedTags() {
  const { data: tags = [] } = useQuery(fetchTagsQueryOptions());
  const pinned = tags
    .filter(
      (tag): tag is Tag & { datePinned: string } =>
        !!tag.datePinned && !tag.dateArchived,
    )
    .sort((a, b) => a.datePinned.localeCompare(b.datePinned));

  if (pinned.length === 0) return null;

  return (
    <div className="hidden min-w-0 items-center lg:flex">
      {/* Only the tags scroll: the links after them stay in view. The padding
          keeps the focus outline from being cut off. */}
      <ul
        aria-label="Pinned tags"
        className="-m-1 flex min-w-0 items-center overflow-x-auto p-1 [scrollbar-width:thin]"
      >
        {pinned.map((tag, i) => (
          <li key={tag.id} className="flex shrink-0 items-center">
            {i > 0 && <span className="bg-border mx-3 h-4 w-px" />}
            <Link
              to="/tag/$tagId"
              params={{ tagId: tag.id }}
              className="text-muted-foreground hover:text-foreground [&.active]:text-foreground max-w-40 truncate text-sm transition-colors [&.active]:font-medium"
              title={tag.name}
            >
              {tag.name}
            </Link>
          </li>
        ))}
      </ul>
      <span className="bg-border mx-3 h-4 w-px shrink-0" />
    </div>
  );
}
