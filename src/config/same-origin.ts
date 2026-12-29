const SAFE_METHODS = ["GET", "HEAD", "OPTIONS"];

/**
 * Whether a browser sent this state-changing request or server function call
 * from another origin. Requests with neither header do not come from a browser
 * page.
 */
export function isRefusedCrossOrigin(request: Request): boolean {
  if (SAFE_METHODS.includes(request.method) && !isServerFnCall(request)) {
    return false;
  }

  const site = request.headers.get("sec-fetch-site");
  if (site) return site !== "same-origin" && site !== "none";

  const origin = request.headers.get("origin");
  if (!origin) return false;
  if (!URL.canParse(origin)) return true;

  // Compare hosts only: the proxy ends TLS, so the scheme differs here. A page
  // cannot set either header on a cross-origin request without a preflight.
  const { host } = new URL(origin);
  return (
    host !== request.headers.get("host") &&
    host !== request.headers.get("x-forwarded-host")
  );
}

/** Matches encoded spellings too, since the framework decodes the path. */
function isServerFnCall(request: Request): boolean {
  const path = new URL(request.url).pathname.replace(/%[0-7][0-9a-f]/gi, (c) =>
    decodeURIComponent(c),
  );
  return path.includes("/_serverFn/");
}
