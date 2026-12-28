// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pushSubscriptions } from "~/db/schema";
import { db, resetDb } from "~/tests/server-harness";
import { ensurePushSubscription } from "./sw-registration";

// The node environment replaces `*.client.*` modules with a stub.
vi.mock("~/config/env.client", () => {
  const clientEnv = { VITE_VAPID_PUBLIC_KEY: "AQID" }; // bytes 1, 2, 3
  return { clientEnv, default: { clientEnv } };
});
vi.mock("~/db", () => import("~/tests/server-harness"));
// Stands in for the RPC hop: the real server functions run against the DB.
vi.mock("./server", async () => {
  const { loadServerFns } = await import("~/tests/server-harness");
  const server = await loadServerFns<typeof import("./server")>(
    "~/features/schedules/server",
  );
  return {
    subscribePush: server.subscribePush,
    unsubscribePush: server.unsubscribePush,
  };
});

const OLD = "https://fcm.googleapis.com/fcm/send/old";
const NEW = "https://fcm.googleapis.com/fcm/send/new";

function fakeSubscription(endpoint: string, key: number[]) {
  return {
    endpoint,
    options: { applicationServerKey: new Uint8Array(key).buffer },
    unsubscribe: vi.fn(async () => true),
    toJSON: () => ({ keys: { p256dh: "p", auth: "a" } }),
  };
}

const subscribe = vi.fn(async () => fakeSubscription(NEW, [1, 2, 3]));

function stubBrowser(existing: ReturnType<typeof fakeSubscription>) {
  const Notification = { permission: "granted" };
  const pushManager = { getSubscription: async () => existing, subscribe };
  vi.stubGlobal("Notification", Notification);
  vi.stubGlobal("window", { Notification, PushManager: {} });
  vi.stubGlobal("navigator", {
    serviceWorker: { ready: Promise.resolve({ pushManager }) },
  });
}

const endpoints = async () =>
  (await db.select().from(pushSubscriptions)).map((s) => s.endpoint);

beforeEach(async () => {
  await resetDb();
  subscribe.mockClear();
  await db.insert(pushSubscriptions).values({
    id: "psb",
    userId: "1",
    endpoint: OLD,
    p256dh: "p",
    auth: "a",
    dateCreated: "2026-01-01T00:00:00.000Z",
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("replaces a subscription made with another VAPID key", async () => {
  const existing = fakeSubscription(OLD, [9, 9, 9]);
  stubBrowser(existing);

  const sub = await ensurePushSubscription();

  expect(existing.unsubscribe).toHaveBeenCalled();
  expect(subscribe).toHaveBeenCalledWith({
    userVisibleOnly: true,
    applicationServerKey: new Uint8Array([1, 2, 3]),
  });
  expect(sub?.endpoint).toBe(NEW);
  expect(await endpoints()).toEqual([NEW]);
});

it("keeps a subscription made with the configured key", async () => {
  const existing = fakeSubscription(OLD, [1, 2, 3]);
  stubBrowser(existing);

  const sub = await ensurePushSubscription();

  expect(existing.unsubscribe).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
  expect(sub?.endpoint).toBe(OLD);
  expect(await endpoints()).toEqual([OLD]);
});
