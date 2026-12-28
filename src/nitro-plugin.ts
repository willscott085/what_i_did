import { definePlugin } from "nitro";

/**
 * Nitro loads the app on its first request. Load it at start-up instead, so
 * the reminder scheduler runs before anyone visits.
 */
export default definePlugin((nitroApp) => {
  if (import.meta.dev) return;

  // Handled in this process: nothing goes over the network.
  void Promise.resolve(nitroApp.fetch(new Request("http://localhost/healthz")))
    .then((res) => {
      // The health check itself answers 200 or 503.
      if (res.status === 500) throw new Error("The app failed to load");
    })
    .catch((err) => {
      console.error("[boot]", err);
      process.exit(1);
    });
});
