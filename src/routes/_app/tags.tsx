import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { PinIcon, PlusIcon, SearchIcon } from "lucide-react";
import { useRef, useState } from "react";
import { ListStatus } from "~/components/ListStatus";
import { ShowHiddenButton } from "~/components/ShowHiddenButton";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { useCreateTag } from "~/features/tags/mutations";
import { fetchTagsQueryOptions } from "~/features/tags/queries";
import type { Tag } from "~/features/tags/types";

export const Route = createFileRoute("/_app/tags")({
  head: () => ({
    meta: [{ title: "Tags - whatIdid" }],
  }),
  loader: async ({ context }) => {
    await context.queryClient.ensureQueryData(fetchTagsQueryOptions());
    return null;
  },
  component: Tags,
});

function Tags() {
  const tagsQuery = useQuery(fetchTagsQueryOptions());
  const tags = tagsQuery.data ?? [];
  const [search, setSearch] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newTagName, setNewTagName] = useState("");
  const addInputRef = useRef<HTMLInputElement>(null);
  const { mutate: createTag } = useCreateTag();

  const filtered = search
    ? tags.filter((t) => t.name.toLowerCase().includes(search.toLowerCase()))
    : tags;
  const active = filtered.filter((t) => !t.dateArchived);
  const archived = filtered.filter((t) => t.dateArchived);

  function handleAdd() {
    const trimmed = newTagName.trim();
    if (!trimmed) {
      setAdding(false);
      setNewTagName("");
      return;
    }
    createTag({ name: trimmed });
    setNewTagName("");
    setAdding(false);
  }

  return (
    <div className="flex min-h-full flex-col justify-center">
      <section>
        <header className="flex items-center justify-start gap-2">
          <h2 className="text-lg font-medium lg:pl-8">Tags</h2>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => {
              setAdding(true);
              requestAnimationFrame(() => addInputRef.current?.focus());
            }}
            aria-label="Add tag"
          >
            <PlusIcon className="size-5" />
          </Button>
        </header>

        {adding && (
          <div className="mt-2 lg:pl-8">
            <Input
              ref={addInputRef}
              aria-label="New tag name"
              placeholder="Tag name…"
              value={newTagName}
              onChange={(e) => setNewTagName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleAdd();
                if (e.key === "Escape") {
                  setAdding(false);
                  setNewTagName("");
                }
              }}
              onBlur={handleAdd}
              className="max-w-xs"
            />
          </div>
        )}

        <div className="relative mt-4 lg:pl-8">
          <SearchIcon className="text-muted-foreground absolute top-1/2 left-2 size-4 -translate-y-1/2 lg:left-10" />
          <Input
            aria-label="Search tags"
            placeholder="Search tags…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-8"
          />
        </div>

        {!tagsQuery.data ? (
          <ListStatus queries={[tagsQuery]} />
        ) : active.length === 0 ? (
          <p className="text-muted-foreground mt-8 text-sm lg:pl-8">
            {archived.length > 0
              ? search
                ? "Only archived tags match your search."
                : "All your tags are archived."
              : search
                ? "No tags match your search."
                : "No tags yet."}
          </p>
        ) : (
          <div className="mt-6">
            <TagLinks tags={active} />
          </div>
        )}

        <div className="mt-4 empty:hidden">
          <ShowHiddenButton
            label="archived"
            count={archived.length}
            shown={showArchived}
            onToggle={() => setShowArchived(!showArchived)}
          />
        </div>
        {showArchived && archived.length > 0 && (
          <div className="mt-2">
            <TagLinks tags={archived} />
          </div>
        )}
      </section>

      <Link
        to="/agents"
        className="text-muted-foreground hover:text-foreground mt-10 self-start text-sm underline lg:pl-8"
      >
        Agent activity
      </Link>
    </div>
  );
}

function TagLinks({ tags }: { tags: Tag[] }) {
  return (
    <div className="flex flex-wrap gap-2 lg:pl-8">
      {tags.map((tag) => (
        <Link
          key={tag.id}
          to="/tag/$tagId"
          params={{ tagId: tag.id }}
          className="text-muted-foreground bg-muted hover:bg-muted/80 inline-flex max-w-full items-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition-colors"
        >
          <span className="min-w-0 break-words">{tag.name}</span>
          {tag.datePinned && !tag.dateArchived && (
            <PinIcon className="size-3 shrink-0" aria-label="Pinned" />
          )}
        </Link>
      ))}
    </div>
  );
}
