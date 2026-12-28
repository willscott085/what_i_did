import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { healthResponse, schedulerHealthResponse } from "~/config/health";
import { checkAccess } from "~/config/access";
import { registerShutdown, trackRequest } from "~/config/shutdown";
import { isCrossOriginWrite } from "~/config/same-origin";
import { bootScheduler } from "~/features/schedules/start-scheduler";

if (process.env.NODE_ENV !== "test") bootScheduler();
// In development the dev server owns the process.
if (import.meta.env.PROD) registerShutdown();

/** Every page and server function request. Static files are served before it. */
export default createServerEntry({
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/healthz") return healthResponse();
    if (pathname === "/healthz/scheduler") return schedulerHealthResponse();

    if (isCrossOriginWrite(request)) {
      return new Response("Cross-origin request refused", { status: 403 });
    }

    const refusal = await checkAccess(request);
    if (refusal) return refusal;

    return trackRequest(async () => handler.fetch(request));
  },
});
