import { describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { fireEvent, render, screen } from "~/tests/TestUtils";
import { SortableList } from "./SortableList";
import type { Task } from "~/features/tasks/types";

const task = (id: string, sortOrder: string) =>
  ({ id, sortOrder, dateCompleted: null }) as Task;

describe("SortableList", () => {
  it("orders keys by byte and keeps the given order for ties", () => {
    render(
      <SortableList
        items={[
          task("aa", "aa"),
          task("tie-1", "a0"),
          task("aB", "aB"),
          task("tie-2", "a0"),
          task("Zz", "Zz"),
        ]}
        onReorder={vi.fn()}
      >
        {(t) => <span data-testid="task">{t.id}</span>}
      </SortableList>,
    );

    expect(screen.getAllByTestId("task").map((el) => el.textContent)).toEqual([
      "Zz",
      "tie-1",
      "tie-2",
      "aB",
      "aa",
    ]);
  });

  it.each([
    ["another day", "2026-01-06", false, [], ["a", "2026-01-06"]],
    ["its own day", "2026-01-05", false, ["a"], null],
    ["a day, with keepOrder", "2026-01-06", true, ["a"], ["a", "2026-01-06"]],
  ])("handles a drop on %s", async (_name, target, keep, shown, dropped) => {
    const user = userEvent.setup();
    const onDropOnDate = vi.fn();
    render(
      <>
        <button data-calendar-date={target}>Day</button>
        <SortableList
          items={[task("a", "a0")]}
          date="2026-01-05"
          keepOrder={keep}
          onReorder={vi.fn()}
          onDropOnDate={onDropOnDate}
        >
          {(t, _dragging, attributes, listeners) => (
            <button data-testid="task" {...attributes} {...listeners}>
              {t.id}
            </button>
          )}
        </SortableList>
      </>,
    );
    // jsdom has no layout: say that the pointer is over the calendar day.
    document.elementsFromPoint = () => [screen.getByText("Day")];

    screen.getByTestId("task").focus();
    await user.keyboard(" ");
    await screen.findByText(/draggable item a/i);
    fireEvent.pointerMove(document);
    await user.keyboard(" ");

    await screen.findByText(/was dropped/);
    expect(screen.queryAllByTestId("task").map((el) => el.textContent)).toEqual(
      shown,
    );
    if (dropped) expect(onDropOnDate).toHaveBeenCalledWith(...dropped);
    else expect(onDropOnDate).not.toHaveBeenCalled();
    Reflect.deleteProperty(document, "elementsFromPoint");
  });
});
