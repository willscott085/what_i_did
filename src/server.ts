import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { healthResponse, schedulerHealthResponse } from "~/config/health";
import { checkAccess } from "~/config/access";
import { isBuilt } from "~/config/built";
import { registerShutdown, trackRequest } from "~/config/shutdown";
import { isRefusedCrossOrigin } from "~/config/same-origin";
import { withSecurityHeaders } from "~/config/security-headers";
import { bootScheduler } from "~/features/schedules/start-scheduler";

if (process.env.NODE_ENV !== "test") bootScheduler();
// In development the dev server owns the process.
if (isBuilt) registerShutdown();

/** Every page and server function request. Static files are served before it. */
export default createServerEntry({
  async fetch(request) {
    return withSecurityHeaders(await respond(request));
  },
});

async function respond(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/healthz") return healthResponse();
  if (pathname === "/healthz/scheduler") return schedulerHealthResponse();

  if (isRefusedCrossOrigin(request)) {
    return new Response("Cross-origin request refused", { status: 403 });
  }

  const refusal = await checkAccess(request);
  if (refusal) return refusal;

  return trackRequest(async () => handler.fetch(request));
}
