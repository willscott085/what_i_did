export const SECURITY_HEADERS = {
  "content-security-policy":
    "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; img-src 'self' data:",
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
};

export function withSecurityHeaders(response: Response): Response {
  try {
    setAll(response.headers);
    return response;
  } catch {
    // Redirects made with `Response.redirect` have immutable headers.
    const copy = new Response(response.body, response);
    setAll(copy.headers);
    return copy;
  }
}

function setAll(headers: Headers): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    headers.set(name, value);
  }
}
