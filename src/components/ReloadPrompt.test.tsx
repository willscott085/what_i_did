import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReloadPrompt } from "./ReloadPrompt";

const prompt = () => screen.queryByText("A new version is available.");
const reload = vi.fn();
let deployed: string;
let worker: EventTarget;

const fetchVersion = vi.fn(async () =>
  Response.json({ buildId: deployed }),
);

/** The user comes back to the tab. */
async function refocus() {
  const calls = fetchVersion.mock.calls.length;
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await waitFor(() =>
    expect(fetchVersion.mock.calls.length).toBeGreaterThan(calls),
  );
  await act(async () => {});
}

beforeEach(() => {
  deployed = __BUILD_ID__;
  worker = Object.assign(new EventTarget(), {
    register: async () => ({ update: async () => {} }),
  });
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: worker,
  });
  vi.stubGlobal("fetch", fetchVersion);
  vi.stubGlobal("location", { reload });
  vi.clearAllMocks();
});

afterEach(() => {
  Reflect.deleteProperty(navigator, "serviceWorker");
  vi.unstubAllGlobals();
});

it("stays quiet while the build is the same", async () => {
  render(<ReloadPrompt />);
  await refocus();

  expect(prompt()).toBeNull();
});

it("prompts on a new build and reloads only when asked", async () => {
  render(<ReloadPrompt />);
  await refocus();

  deployed = "next-build";
  await refocus();
  // A new service worker claims open tabs on every change to `sw.js`.
  worker.dispatchEvent(new Event("controllerchange"));

  expect(prompt()).toBeInTheDocument();
  expect(reload).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: "Reload" }));
  expect(reload).toHaveBeenCalledOnce();
});

it("stays dismissed until there is a newer build", async () => {
  deployed = "next-build";
  render(<ReloadPrompt />);
  await refocus();

  await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  await refocus();
  expect(prompt()).toBeNull();

  deployed = "later-build";
  await refocus();
  expect(prompt()).toBeInTheDocument();
});
