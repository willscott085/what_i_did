import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import type { Task } from "~/features/tasks/types";
import { updateTask } from "~/features/tasks/server";
import { createQueryClient } from "~/utils/query-client";
import { TaskItem } from "./TaskItem";

vi.mock("~/features/tasks/server", () => ({
  completeTask: vi.fn(),
  updateTask: vi.fn(),
}));

const task: Task = {
  id: "tsk_1",
  title: "Old title",
  notes: "Old notes",
  startDate: null,
  dateCreated: "2026-01-01T00:00:00.000Z",
  dateCompleted: null,
  userId: "1",
  parentTaskId: null,
  sortOrder: "a0",
  subtaskCount: 0,
  completedSubtaskCount: 0,
  tags: [],
};

function setup() {
  const client = createQueryClient();
  const item = (value: Task) => (
    <QueryClientProvider client={client}>
      <TaskItem task={value} isDragging={false} />
    </QueryClientProvider>
  );
  const view = render(item(task));
  return {
    user: userEvent.setup(),
    update: (patch: Partial<Task>) =>
      view.rerender(item({ ...task, ...patch })),
    title: () => view.container.querySelector("#tsk_1-title")!,
    notes: () => screen.getByPlaceholderText("Add notes…"),
  };
}

beforeEach(() => {
  vi.mocked(updateTask)
    .mockReset()
    .mockResolvedValue(undefined as never);
});

it("an untouched row follows newer values and writes nothing on blur", async () => {
  const { user, update, title, notes } = setup();

  await user.click(title());
  update({ title: "Title from elsewhere", notes: "Notes from elsewhere" });
  expect(title()).toHaveValue("Title from elsewhere");
  expect(notes()).toHaveValue("Notes from elsewhere");
  await user.tab();

  expect(updateTask).not.toHaveBeenCalled();
});

it("sends only the edited field, then follows newer values again", async () => {
  const { user, update, title } = setup();

  await user.type(title(), "!");
  update({ notes: "Notes from elsewhere" });
  await user.tab();

  await waitFor(() => expect(updateTask).toHaveBeenCalledOnce());
  expect(updateTask).toHaveBeenCalledWith({
    data: { id: "tsk_1", title: "Old title!" },
  });

  update({ title: "Old title!" });
  update({ title: "Renamed later" });
  await waitFor(() => expect(title()).toHaveValue("Renamed later"));
});

it("vibrates on completion where the browser can", async () => {
  const { user } = setup();
  const vibrate = vi.fn();
  await user.click(screen.getByRole("checkbox"));

  Object.defineProperty(navigator, "vibrate", {
    value: vibrate,
    configurable: true,
  });
  await user.click(screen.getByRole("checkbox"));
  Reflect.deleteProperty(navigator, "vibrate");

  expect(vibrate).toHaveBeenCalledExactlyOnceWith(10);
});
