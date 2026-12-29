import webpush from "web-push";
import { eq } from "drizzle-orm";
import { db } from "~/db";
import { redactDbError } from "~/db/errors";
import { pushSubscriptions } from "~/db/schema";
import { serverEnv } from "~/config/env.server";

export type PushPayload = {
  title: string;
  body: string;
  url?: string;
  /** Notifications with the same tag replace each other. */
  tag?: string;
};

export type PushResult =
  { ok: true } | { ok: false; retry: boolean; error: string };

const REQUEST_TIMEOUT_MS = 10_000;
const TTL_SECONDS = 24 * 60 * 60;

let configured = false;
let warnedMissing = false;

function configure(): boolean {
  if (configured) return true;
  const publicKey = serverEnv.VAPID_PUBLIC_KEY;
  const privateKey = serverEnv.VAPID_PRIVATE_KEY;
  const subject = serverEnv.VAPID_SUBJECT;
  if (!publicKey || !privateKey || !subject) {
    if (!warnedMissing) {
      warnedMissing = true;
      console.warn(
        "[push] VAPID keys not configured — push notifications disabled. " +
          "Set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT to enable.",
      );
    }
    return false;
  }
  webpush.setVapidDetails(subject, publicKey, privateKey);
  configured = true;
  console.info("[push] VAPID configured");
  return true;
}

/**
 * Send a push notification to every subscription registered for `userId`.
 * Succeeds if at least one subscription accepts it. Stale subscriptions
 * (410/404) are pruned automatically.
 */
export async function sendPushNotification(
  userId: string,
  payload: PushPayload,
): Promise<PushResult> {
  if (!configure()) {
    return { ok: false, retry: false, error: "Push is not configured" };
  }

  const subs = await db
    .select()
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId));

  if (subs.length === 0) {
    console.info(`[push] No subscriptions for user ${userId}`);
    return { ok: false, retry: false, error: "No push subscriptions" };
  }

  console.info(
    `[push] Sending ${payload.tag ?? "notification"} to ${subs.length} subscription(s)`,
  );

  const body = JSON.stringify(payload);

  const errors = await Promise.all(
    subs.map(async (s): Promise<{ gone: boolean; error: string } | null> => {
      try {
        await withDeadline(
          webpush.sendNotification(
            {
              endpoint: s.endpoint,
              keys: { p256dh: s.p256dh, auth: s.auth },
            },
            body,
            { timeout: REQUEST_TIMEOUT_MS, TTL: TTL_SECONDS },
          ),
        );
        return null;
      } catch (err: unknown) {
        const statusCode =
          typeof err === "object" && err && "statusCode" in err
            ? (err as { statusCode?: number }).statusCode
            : undefined;
        const gone = statusCode === 404 || statusCode === 410;
        if (gone) {
          await db
            .delete(pushSubscriptions)
            .where(eq(pushSubscriptions.endpoint, s.endpoint))
            .catch((e) =>
              console.error("Failed to prune subscription:", redactDbError(e)),
            );
        } else {
          console.error(
            "Push send error:",
            statusCode ?? (err instanceof Error ? err.message : "unknown"),
          );
        }
        const message = err instanceof Error ? err.message : String(err);
        return {
          gone,
          error: statusCode ? `${message} (${statusCode})` : message,
        };
      }
    }),
  );

  const failures = errors.filter((e) => e !== null);
  if (failures.length < subs.length) return { ok: true };
  return {
    ok: false,
    retry: failures.some((f) => !f.gone),
    error: failures.map((f) => f.error).join("; "),
  };
}

/**
 * web-push's own timeout only covers idle sockets, and its promise never
 * settles if the response stalls after the headers.
 */
async function withDeadline<T>(request: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Push request timed out")),
      REQUEST_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([request, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
