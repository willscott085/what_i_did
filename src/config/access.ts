import { createRemoteJWKSet, errors, jwtVerify } from "jose";
import type { JWTVerifyGetKey } from "jose";
import { isBuilt } from "./built";
import { serverEnv } from "./env.server";

const CERTS_MAX_AGE_MS = 24 * 60 * 60 * 1000;

class CertsUnavailable extends Error {}

/**
 * What a token is good for: the whole app, or only the tools at `/mcp`. Each
 * has an Access application, and so an audience, of its own.
 */
type Target = "app" | "mcp";

const access = (() => {
  const { CF_ACCESS_TEAM_DOMAIN, CF_ACCESS_AUD, CF_ACCESS_EMAIL } = serverEnv;
  // The schema allows all three or none.
  if (!CF_ACCESS_TEAM_DOMAIN || !CF_ACCESS_AUD || !CF_ACCESS_EMAIL) {
    // A built server counts as production, whatever NODE_ENV says.
    if (isBuilt && serverEnv.ALLOW_UNAUTHENTICATED !== "true") {
      throw new Error(
        "CF_ACCESS_TEAM_DOMAIN, CF_ACCESS_AUD and CF_ACCESS_EMAIL are required, unless ALLOW_UNAUTHENTICATED=true",
      );
    }
    console.warn(
      "[access] WARNING: the CF_ACCESS_* variables are not set. " +
        "Requests are not authenticated: anyone who can reach this server can read and change all data.",
    );
    return null;
  }

  const issuer = `https://${CF_ACCESS_TEAM_DOMAIN}`;
  const certs = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`), {
    // A token signed with an unknown key also triggers a refresh.
    cacheMaxAge: CERTS_MAX_AGE_MS,
  });
  const getKey: JWTVerifyGetKey = async (header, token) => {
    try {
      return await certs(header, token);
    } catch (err) {
      // These say the token picks no single key, not that loading failed.
      if (
        err instanceof errors.JWKSNoMatchingKey ||
        err instanceof errors.JWKSMultipleMatchingKeys
      ) {
        throw err;
      }
      throw new CertsUnavailable("Could not load the Access certificates", {
        cause: err,
      });
    }
  };

  console.info(`[access] Verifying Cloudflare Access tokens from ${issuer}`);
  return {
    issuer,
    audiences: { app: CF_ACCESS_AUD, mcp: serverEnv.CF_ACCESS_MCP_AUD },
    email: CF_ACCESS_EMAIL,
    mcpClientIds: serverEnv.CF_ACCESS_MCP_CLIENT_IDS ?? [],
    getKey,
  };
})();

/**
 * Whether `/mcp` serves agents. Without Access, only the dev server does. A
 * build made with NODE_ENV=development also has `DEV` set, hence `isBuilt`.
 */
export function isMcpOn(): boolean {
  if (access) return access.audiences.mcp !== undefined;
  return import.meta.env.DEV && !isBuilt;
}

const mcpActors = new WeakMap<Request, string>();

/**
 * Who sent a request that `checkAccess` let through to `/mcp`: the client ID of
 * a service token, or `user` for the owner.
 */
export function mcpActor(request: Request): string {
  return mcpActors.get(request) ?? "user";
}

/**
 * Verify the token Cloudflare Access adds to every request it lets through.
 * Returns the response to send instead when the request must be refused.
 */
export async function checkAccess(
  request: Request,
  target: Target = "app",
): Promise<Response | null> {
  if (target === "mcp" && !isMcpOn()) return refuse(403, "MCP is off");
  if (!access) return null;

  // `jwtVerify` skips the audience check when it is given none.
  const audience = access.audiences[target];
  if (!audience) return refuse(403, `no audience is set for ${target}`);

  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token) return refuse(403, "no Cloudflare Access token");

  try {
    const { payload } = await jwtVerify(token, access.getKey, {
      issuer: access.issuer,
      audience,
      algorithms: ["RS256"],
      requiredClaims: ["exp"],
      clockTolerance: 60,
    });
    const { email, common_name: clientId } = payload;
    const isOwner =
      typeof email === "string" && email.toLowerCase() === access.email;

    // Service tokens have a client ID and no email.
    if (target === "mcp" && clientId) {
      if (email) return refuse(403, "the token has an email and a client ID");
      if (
        typeof clientId !== "string" ||
        !access.mcpClientIds.includes(clientId)
      ) {
        return refuse(403, "the client is not in CF_ACCESS_MCP_CLIENT_IDS");
      }
      mcpActors.set(request, clientId);
      return null;
    }

    if (!isOwner) return refuse(403, "the token is not for CF_ACCESS_EMAIL");
    return null;
  } catch (err) {
    if (err instanceof CertsUnavailable) {
      console.error("[access]", err);
      return refuse(503, err.message);
    }
    return refuse(403, err instanceof Error ? err.message : String(err));
  }
}

function refuse(status: 403 | 503, reason: string): Response {
  console.warn(`[access] Refused a request (${status}): ${reason}`);
  return new Response(
    status === 403
      ? "Not signed in through Cloudflare Access"
      : "Sign-in could not be checked, try again shortly",
    { status, headers: { "cache-control": "no-store" } },
  );
}
