import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { toast, Toaster } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { processNoteWithAI } from "~/features/notes/ai";
import { fetchNoteQueryOptions } from "~/features/notes/queries";
import { createNote, fetchNote, updateNote } from "~/features/notes/server";
import {
  createEventWithSchedule,
  createSchedule,
  updateSchedule,
} from "~/features/schedules/server";
import { fetchTaskQueryOptions } from "~/features/tasks/queries";
import {
  createTask,
  fetchTaskWithRelations,
  updateTask,
} from "~/features/tasks/server";
import { createQueryClient } from "~/utils/query-client";
import { NoteDialog } from "./NoteDialog";
import { ReminderDialog } from "./ReminderDialog";
import { TaskDialog } from "./TaskDialog";

vi.mock("~/features/tasks/server", () => ({
  completeTask: vi.fn(),
  createTask: vi.fn(),
  deleteTask: vi.fn(),
  fetchTaskWithRelations: vi.fn(),
  updateTask: vi.fn(),
}));
vi.mock("~/features/notes/server", () => ({
  createNote: vi.fn(),
  fetchNote: vi.fn(),
  updateNote: vi.fn(),
}));
vi.mock("~/features/notes/ai", () => ({ processNoteWithAI: vi.fn() }));
vi.mock("~/features/tags/server", () => ({ fetchTags: vi.fn(async () => []) }));
vi.mock("~/features/schedules/server", () => ({
  createEventWithSchedule: vi.fn(),
  createSchedule: vi.fn(),
  fetchSchedulesForItem: vi.fn(async () => []),
  updateReminderItem: vi.fn(),
  updateSchedule: vi.fn(),
}));

// Radix measures with it; jsdom has none.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

// The drawer uses both on pointer events; jsdom has neither.
Element.prototype.setPointerCapture = () => {};
Object.defineProperty(CSSStyleDeclaration.prototype, "transform", {
  configurable: true,
  writable: true,
  value: "none",
});

const STAMP = "2026-01-01T00:00:00.000Z";

const task = {
  id: "tsk_1",
  title: "Old title",
  notes: "Old notes",
  startDate: "2026-06-01",
  dateCreated: STAMP,
  dateCompleted: null,
  userId: "1",
  parentTaskId: null,
  sortOrder: "a0",
  subtaskCount: 0,
  completedSubtaskCount: 0,
  tags: [],
};
const loadedTask = { ...task, subtasks: [] };

const note = {
  id: "nte_1",
  title: "Old title",
  content: "Old content",
  date: "2026-06-01",
  userId: "1",
  sortOrder: "a0",
  dateCreated: STAMP,
  dateUpdated: STAMP,
  tags: [],
};
const loadedNote = { ...note, metadata: null };

const pending = () => new Promise<never>(() => {});

function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((r) => (resolve = r));
  return { promise: promise as Promise<never>, resolve };
}

function setup(ui: ReactNode, seed?: [readonly unknown[], unknown]) {
  // The app's client, so the global toast is the real one.
  const client = createQueryClient();
  const { queries } = client.getDefaultOptions();
  client.setDefaultOptions({ queries: { ...queries, retry: false } });
  if (seed) client.setQueryData(seed[0], seed[1]);
  render(
    <QueryClientProvider client={client}>
      {ui}
      <Toaster />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

const button = (name: string) => screen.getByRole("button", { name });
const field = (label: string) => screen.getByLabelText(label);
const saveButton = () => screen.findByRole("button", { name: "Save" });

async function retype(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
  text: string,
) {
  await user.clear(field(label));
  await user.type(field(label), text);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(toast, "error");
});

afterEach(() => {
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
});

describe("editing over data that changes underneath", () => {
  it("task: follows newer values and sends only the edited field", async () => {
    const fresh = deferred();
    vi.mocked(fetchTaskWithRelations).mockReturnValue(fresh.promise);
    vi.mocked(updateTask).mockResolvedValue(undefined as never);
    const onOpenChange = vi.fn();
    const user = setup(
      <TaskDialog open onOpenChange={onOpenChange} task={task} />,
      [fetchTaskQueryOptions("tsk_1").queryKey, loadedTask],
    );

    await retype(user, "Notes", "Typed here");
    await act(async () =>
      fresh.resolve({
        ...loadedTask,
        title: "Title from elsewhere",
        notes: "Notes from elsewhere",
        startDate: "2026-07-01",
      }),
    );

    await waitFor(() =>
      expect(field("Title")).toHaveValue("Title from elsewhere"),
    );
    expect(field("Notes")).toHaveValue("Typed here");
    await user.click(button("Save"));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(vi.mocked(updateTask).mock.calls).toEqual([
      [{ data: { id: "tsk_1", notes: "Typed here", userId: "1" } }],
    ]);
  });

  it("note: follows newer values and sends only the edited field", async () => {
    const fresh = deferred();
    vi.mocked(fetchNote).mockReturnValue(fresh.promise);
    vi.mocked(updateNote).mockResolvedValue(undefined as never);
    const onOpenChange = vi.fn();
    const user = setup(
      <NoteDialog open onOpenChange={onOpenChange} note={note} />,
      [fetchNoteQueryOptions("nte_1").queryKey, loadedNote],
    );

    await retype(user, "Title", "Typed title");
    await act(async () =>
      fresh.resolve({ ...loadedNote, content: "Content from elsewhere" }),
    );

    await waitFor(() =>
      expect(field("Content")).toHaveValue("Content from elsewhere"),
    );
    await user.click(button("Save"));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(vi.mocked(updateNote).mock.calls).toEqual([
      [{ data: { id: "nte_1", title: "Typed title", userId: "1" } }],
    ]);
    expect(processNoteWithAI).not.toHaveBeenCalled();
  });

  it.each([
    [
      "task",
      (close: () => void) => (
        <TaskDialog open onOpenChange={close} task={task} />
      ),
    ],
    [
      "note",
      (close: () => void) => (
        <NoteDialog open onOpenChange={close} note={note} />
      ),
    ],
  ])("%s: saving untouched writes nothing", async (_name, dialog) => {
    vi.mocked(fetchTaskWithRelations).mockResolvedValue(loadedTask as never);
    vi.mocked(fetchNote).mockResolvedValue(loadedNote as never);
    const onOpenChange = vi.fn();
    const user = setup(dialog(onOpenChange));

    await user.click(await saveButton());

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(updateTask).not.toHaveBeenCalled();
    expect(updateNote).not.toHaveBeenCalled();
    expect(processNoteWithAI).not.toHaveBeenCalled();
  });
});

describe("editing with no data", () => {
  const dialogs = [
    [
      "Task",
      <TaskDialog key="t" open onOpenChange={() => {}} task={task} />,
      vi.mocked(fetchTaskWithRelations),
    ],
    [
      "Note",
      <NoteDialog key="n" open onOpenChange={() => {}} note={note} />,
      vi.mocked(fetchNote),
    ],
  ] as const;

  const expectNoForm = () => {
    expect(screen.queryByRole("button", { name: "Create" })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  };

  it.each(dialogs)("%s: waits while loading", (_name, dialog, fetch) => {
    fetch.mockImplementation(pending);
    setup(dialog);

    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expectNoForm();
  });

  // A paused query is neither loading nor failed.
  it.each(dialogs)("%s: waits while offline", (_name, dialog, fetch) => {
    fetch.mockImplementation(pending);
    onlineManager.setOnline(false);
    setup(dialog);

    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expectNoForm();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(dialogs)("%s: says it is gone", async (name, dialog, fetch) => {
    fetch.mockResolvedValue(null as never);
    setup(dialog);

    expect(await screen.findByText(`${name} not found`)).toBeInTheDocument();
    expectNoForm();
  });
});

describe("a failed write", () => {
  const failure = new Error("Server down");

  function expectOneToast(title: string) {
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith(title, expect.anything());
  }

  it.each([
    ["update", { task }, updateTask],
    ["create", {}, createTask],
  ] as const)("task %s: one toast, stays open", async (_name, props, write) => {
    vi.mocked(fetchTaskWithRelations).mockResolvedValue(loadedTask as never);
    vi.mocked(write).mockRejectedValue(failure);
    const onOpenChange = vi.fn();
    const user = setup(
      <TaskDialog open onOpenChange={onOpenChange} {...props} />,
    );

    await user.type(await screen.findByLabelText("Title"), " typed");
    const typed = (field("Title") as HTMLInputElement).value;
    await user.click(screen.getByRole("button", { name: /^(Save|Create)$/ }));

    expect(await screen.findByText("Server down")).toBeInTheDocument();
    expectOneToast("Failed to save changes");
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(field("Title")).toHaveValue(typed);
  });

  it.each([
    ["update", { note }, updateNote],
    ["create", {}, createNote],
  ] as const)("note %s: one toast, stays open", async (_name, props, write) => {
    vi.mocked(fetchNote).mockResolvedValue(loadedNote as never);
    vi.mocked(write).mockRejectedValue(failure);
    const onOpenChange = vi.fn();
    const user = setup(
      <NoteDialog open onOpenChange={onOpenChange} {...props} />,
    );

    await user.type(await screen.findByLabelText("Content"), " typed");
    const typed = (field("Content") as HTMLTextAreaElement).value;
    await user.click(screen.getByRole("button", { name: /^(Save|Create)$/ }));

    expect(await screen.findByText("Server down")).toBeInTheDocument();
    expectOneToast("Failed to save changes");
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(field("Content")).toHaveValue(typed);
    expect(processNoteWithAI).not.toHaveBeenCalled();
  });

  it("pending reminder: one toast, stays open with the reminder", async () => {
    vi.mocked(fetchTaskWithRelations).mockResolvedValue(loadedTask as never);
    vi.mocked(createSchedule).mockRejectedValue(failure);
    const onOpenChange = vi.fn();
    const user = setup(
      <TaskDialog open onOpenChange={onOpenChange} task={task} />,
    );

    await saveButton();
    await user.click(button("Add"));
    await user.click(button("Save"));

    expect(await screen.findByText("Server down")).toBeInTheDocument();
    expectOneToast("Failed to save changes");
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(button("Add reminder")).toBeInTheDocument();
  });

  it.each([
    [
      "edit",
      {
        id: "sch_1",
        itemId: "tsk_1",
        itemTitle: "Water plants",
        itemContent: null,
        itemType: "task",
        reminderTime: "2026-06-01T09:00:00.000Z",
        rrule: null,
        snoozedUntil: null,
        cloneOnFire: false,
        status: "active",
        dateCreated: STAMP,
        dateUpdated: STAMP,
      },
      updateSchedule,
    ],
    ["create", null, createEventWithSchedule],
  ] as const)(
    "reminder %s: the dialog's own toast only",
    async (_name, reminder, write) => {
      vi.mocked(write).mockRejectedValue(failure);
      const onOpenChange = vi.fn();
      const user = setup(
        <ReminderDialog
          open
          onOpenChange={onOpenChange}
          reminder={reminder}
        />,
      );

      await user.type(field("Title"), "!");
      await user.click(screen.getByRole("button", { name: /^(Save|Create)$/ }));

      expect(await screen.findByText("Server down")).toBeInTheDocument();
      expectOneToast("Failed to save reminder");
      expect(onOpenChange).not.toHaveBeenCalled();
    },
  );
});
