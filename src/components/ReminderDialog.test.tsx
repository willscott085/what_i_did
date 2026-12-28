import { Toaster } from "sonner";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "~/tests/TestUtils";
import {
  updateReminderItem,
  updateSchedule,
} from "~/features/schedules/server";
import type { ScheduleWithItem } from "~/features/schedules/types";
import { ReminderDialog } from "./ReminderDialog";

vi.mock("~/features/schedules/server", () => ({
  updateReminderItem: vi.fn(),
  updateSchedule: vi.fn(),
}));

// Radix measures the switch with it; jsdom has none.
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

function makeReminder(
  overrides: Partial<ScheduleWithItem> = {},
): ScheduleWithItem {
  return {
    id: "sch_1",
    itemId: "tsk_1",
    itemTitle: "Water plants",
    itemContent: "The ones on the balcony",
    itemType: "task",
    reminderTime: "2026-06-01T09:00:00.000Z",
    rrule: null,
    snoozedUntil: null,
    cloneOnFire: false,
    status: "active",
    dateCreated: "2026-01-01T00:00:00.000Z",
    dateUpdated: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function openDialog(overrides: Partial<ScheduleWithItem> = {}) {
  const onOpenChange = vi.fn();
  const user = userEvent.setup();
  render(
    <>
      <ReminderDialog
        open
        onOpenChange={onOpenChange}
        reminder={makeReminder(overrides)}
      />
      <Toaster />
    </>,
  );
  return {
    user,
    onOpenChange,
    title: screen.getByLabelText("Title"),
    description: screen.getByLabelText("Description"),
    save: screen.getByRole("button", { name: "Save" }),
  };
}

const sentItemUpdate = () =>
  vi.mocked(updateReminderItem).mock.calls[0][0].data;

beforeEach(() => {
  vi.mocked(updateReminderItem).mockReset();
  vi.mocked(updateSchedule)
    .mockReset()
    .mockResolvedValue(makeReminder() as never);
});

describe("editing a reminder", () => {
  it("prefills the description", () => {
    const { description } = openDialog();

    expect(description).toHaveValue("The ones on the balcony");
  });

  it("sends no item update when title and description are unchanged", async () => {
    const { user, save, onOpenChange } = openDialog();

    await user.click(save);

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(updateSchedule).toHaveBeenCalledOnce();
    expect(updateReminderItem).not.toHaveBeenCalled();
  });

  it.each(["task", "note", "event"])(
    "sends only the new title of a %s",
    async (itemType) => {
      const { user, title, save, onOpenChange } = openDialog({ itemType });

      await user.clear(title);
      await user.type(title, "Feed the cat");
      await user.click(save);

      await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
      expect(sentItemUpdate()).toEqual({
        itemId: "tsk_1",
        title: "Feed the cat",
        userId: "1",
      });
    },
  );

  it("sends only the new description", async () => {
    const { user, description, save, onOpenChange } = openDialog();

    await user.clear(description);
    await user.type(description, "Kitchen too");
    await user.click(save);

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(sentItemUpdate()).toEqual({
      itemId: "tsk_1",
      content: "Kitchen too",
      userId: "1",
    });
  });

  it("clears the description of a task", async () => {
    const { user, description, save, onOpenChange } = openDialog();

    await user.clear(description);
    await user.click(save);

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(sentItemUpdate()).toMatchObject({ content: null });
  });

  it("blocks Save when a note's content is emptied", async () => {
    const { user, description, save } = openDialog({ itemType: "note" });

    await user.clear(description);
    await user.type(description, "   ");

    expect(save).toBeDisabled();
    await user.type(screen.getByLabelText("Title"), "{Enter}");
    expect(updateReminderItem).not.toHaveBeenCalled();
    expect(updateSchedule).not.toHaveBeenCalled();
  });

  it("saves an untitled note without asking for a title", async () => {
    const { user, save, onOpenChange } = openDialog({
      itemType: "note",
      itemTitle: "",
    });

    await user.click(save);

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(updateSchedule).toHaveBeenCalledOnce();
  });

  const sentTime = () =>
    vi.mocked(updateSchedule).mock.calls[0][0].data.reminderTime;

  // A sent time cancels a snooze. Seconds are lost in the picker's value.
  it("sends no time when only the title is edited", async () => {
    const { user, title, save } = openDialog({
      reminderTime: "2026-06-01T09:00:30.500Z",
    });

    await user.type(title, "!");
    await user.click(save);

    await waitFor(() => expect(updateSchedule).toHaveBeenCalledOnce());
    expect(sentTime()).toBeUndefined();
  });

  it("sends an edited time", async () => {
    const { user, save } = openDialog();

    await user.click(
      screen.getByRole("button", { name: "Pick a date & time" }),
    );
    fireEvent.change(screen.getByLabelText("Time"), {
      target: { value: "10:30" },
    });
    await user.keyboard("{Escape}");
    await user.click(save);

    await waitFor(() => expect(updateSchedule).toHaveBeenCalledOnce());
    const expected = new Date("2026-06-01T09:00:00.000Z");
    expected.setHours(10, 30);
    expect(sentTime()).toBe(expected.toISOString());
  });

  it("shows a toast and stays open when the item update is rejected", async () => {
    vi.mocked(updateReminderItem).mockRejectedValue(
      new Error("Item not found"),
    );
    const { user, title, save, onOpenChange } = openDialog();

    await user.type(title, "!");
    await user.click(save);

    expect(
      await screen.findByText("Failed to save reminder"),
    ).toBeInTheDocument();
    expect(screen.getByText("Item not found")).toBeInTheDocument();
    expect(updateSchedule).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("shows a toast and stays open when the schedule update is rejected", async () => {
    vi.mocked(updateSchedule).mockRejectedValue(new Error("Server down"));
    const { user, save, onOpenChange } = openDialog();

    await user.click(save);

    expect(await screen.findByText("Server down")).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
