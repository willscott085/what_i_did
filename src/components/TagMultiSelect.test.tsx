import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Tag } from "~/features/tags/types";
import { render, screen } from "~/tests/TestUtils";
import { TagMultiSelect } from "./TagMultiSelect";

const tag = (name: string, dateArchived: string | null = null): Tag => ({
  id: name,
  name,
  description: null,
  color: null,
  datePinned: null,
  dateArchived,
  userId: "1",
  dateCreated: "2026-01-01",
  updatedAt: "2026-01-01",
});

vi.mock("~/features/tags/server", () => ({
  fetchTags: vi.fn(async () => [
    tag("work"),
    tag("old", "2026-01-01"),
    tag("older", "2026-01-01"),
  ]),
}));

const options = () =>
  screen
    .getAllByRole("listitem")
    .map((el) => el.textContent?.replace("Archived", " (archived)"));

describe("archived tags", () => {
  it("are offered only when they are selected or searched for", async () => {
    const user = userEvent.setup();
    render(<TagMultiSelect selectedTagIds={["old"]} onChange={vi.fn()} />);

    // A selected tag keeps its chip.
    await user.click(await screen.findByText("old"));
    expect(options()).toEqual(["work", "old (archived)"]);

    const search = screen.getByPlaceholderText("Search or create…");
    await user.type(search, " ");
    expect(options()).toEqual(["work", "old (archived)"]);

    await user.type(search, "older");
    expect(options()).toEqual(["older (archived)"]);
  });
});
