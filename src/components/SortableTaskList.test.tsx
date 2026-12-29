import { describe, expect, it, vi } from "vitest";
import { render, screen } from "~/tests/TestUtils";
import { SortableTaskList } from "./SortableTaskList";
import type { Task } from "~/features/tasks/types";

const task = (id: string, sortOrder: string) =>
  ({ id, sortOrder, dateCompleted: null }) as Task;

describe("SortableTaskList", () => {
  it("orders keys by byte and keeps the given order for ties", () => {
    render(
      <SortableTaskList
        tasks={[
          task("aa", "aa"),
          task("tie-1", "a0"),
          task("aB", "aB"),
          task("tie-2", "a0"),
          task("Zz", "Zz"),
        ]}
        onReorder={vi.fn()}
      >
        {(t) => <span data-testid="task">{t.id}</span>}
      </SortableTaskList>,
    );

    expect(screen.getAllByTestId("task").map((el) => el.textContent)).toEqual([
      "Zz",
      "tie-1",
      "tie-2",
      "aB",
      "aa",
    ]);
  });
});
