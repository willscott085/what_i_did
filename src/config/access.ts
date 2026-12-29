import { createRemoteJWKSet, errors, jwtVerify } from "jose";
import type { JWTVerifyGetKey } from "jose";
import { serverEnv } from "./env.server";

const CERTS_MAX_AGE_MS = 24 * 60 * 60 * 1000;

class CertsUnavailable extends Error {}

const access = (() => {
  const { CF_ACCESS_TEAM_DOMAIN, CF_ACCESS_AUD } = serverEnv;
  if (!CF_ACCESS_TEAM_DOMAIN || !CF_ACCESS_AUD) {
    console.warn(
      "[access] WARNING: CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD are not set. " +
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
  return { issuer, audience: CF_ACCESS_AUD, getKey };
})();

/**
 * Verify the token Cloudflare Access adds to every request it lets through.
 * Returns the response to send instead when the request must be refused.
 */
export async function checkAccess(request: Request): Promise<Response | null> {
  if (!access) return null;

  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token) return refuse(403, "no Cloudflare Access token");

  try {
    await jwtVerify(token, access.getKey, {
      issuer: access.issuer,
      audience: access.audience,
      algorithms: ["RS256"],
      requiredClaims: ["exp"],
      clockTolerance: 60,
    });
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
