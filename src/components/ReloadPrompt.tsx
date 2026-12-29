import { useEffect, useState, useSyncExternalStore } from "react";

const CHECK_INTERVAL_MS = 5 * 60 * 1000;

const subscribe = () => () => {};
const getSnapshot = () => true;
const getServerSnapshot = () => false;

/**
 * Client-only SW registration + update prompt. Replaces `vite-plugin-pwa`'s
 * `useRegisterSW` hook; we now ship a hand-rolled `public/sw.js` that Nitro
 * serves as a real static file. The PWA plugin's generated SW landed on disk
 * *after* Nitro baked its asset manifest, causing /sw.js to 404.
 */
export function ReloadPrompt() {
  const isClient = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getServerSnapshot,
  );

  if (!isClient) return null;

  return <ReloadPromptInner />;
}

function ReloadPromptInner() {
  const [newBuildId, setNewBuildId] = useState<string | null>(null);
  const [dismissedId, setDismissedId] = useState<string | null>(null);

  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
      return;
    }

    let interval: ReturnType<typeof setInterval> | undefined;

    const register = async () => {
      try {
        const registration = await navigator.serviceWorker.register("/sw.js", {
          type: "classic",
          updateViaCache: "none",
        });

        interval = setInterval(
          () => {
            registration.update().catch(() => {});
          },
          60 * 60 * 1000,
        );
      } catch (err) {
        console.error("SW registration error:", err);
      }
    };

    void register();

    return () => clearInterval(interval);
  }, []);

  // `sw.js` rarely changes between deploys, so compare build ids instead.
  useEffect(() => {
    async function check() {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch("/version.json", { cache: "no-store" });
        if (!res.ok) return;
        const { buildId } = (await res.json()) as { buildId?: string };
        if (buildId && buildId !== __BUILD_ID__) setNewBuildId(buildId);
      } catch {
        // Offline or signed out: try again later.
      }
    }

    void check();
    const interval = setInterval(check, CHECK_INTERVAL_MS);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);

  if (!newBuildId || newBuildId === dismissedId) return null;

  return (
    <div className="border-border bg-card fixed right-4 bottom-4 z-50 flex items-center gap-3 rounded-lg border p-4 shadow-lg">
      <p className="text-foreground text-sm">A new version is available.</p>
      <button
        className="bg-primary text-primary-foreground rounded-md px-3 py-1.5 text-sm font-medium"
        onClick={() => window.location.reload()}
      >
        Reload
      </button>
      <button
        className="text-muted-foreground hover:text-foreground rounded-md px-3 py-1.5 text-sm"
        onClick={() => setDismissedId(newBuildId)}
      >
        Dismiss
      </button>
    </div>
  );
}
