import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { healthResponse, schedulerHealthResponse } from "~/config/health";
import { checkAccess, isMcpOn, mcpActor } from "~/config/access";
import { isBuilt } from "~/config/built";
import { registerShutdown, trackRequest } from "~/config/shutdown";
import { isRefusedCrossOrigin } from "~/config/same-origin";
import { withSecurityHeaders } from "~/config/security-headers";
import { cleanUpHistory } from "~/features/agent-activity/history";
import { bootScheduler } from "~/features/schedules/start-scheduler";

if (process.env.NODE_ENV !== "test") {
  bootScheduler();
  void cleanUpHistory();
}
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

  // Only this exact path takes an agent's token, and it only leads to the tools.
  if (pathname === "/mcp" && isMcpOn()) return respondMcp(request);

  const refusal = await checkAccess(request, "app");
  if (refusal) return refusal;

  return trackRequest(async () => handler.fetch(request));
}

async function respondMcp(request: Request): Promise<Response> {
  const refusal = await checkAccess(request, "mcp");
  if (refusal) return refusal;

  return trackRequest(async () => {
    // Loaded here so that a fault in it cannot stop the app from starting.
    const { handleMcp } = await import("~/features/mcp/handler");
    const response = await handleMcp(request, mcpActor(request));
    response.headers.set("cache-control", "no-store");
    return response;
  });
}
