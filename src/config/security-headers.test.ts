// @vitest-environment node
import { withSecurityHeaders } from "./security-headers";

it("keeps the status, headers and body stream", () => {
  const original = new Response("page", {
    status: 404,
    headers: { "x-page": "1" },
  });
  const { body } = original;

  const response = withSecurityHeaders(original);

  expect(response.status).toBe(404);
  expect(response.headers.get("x-page")).toBe("1");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.body).toBe(body);
});

it("handles a redirect with immutable headers", () => {
  const response = withSecurityHeaders(
    Response.redirect("http://app.test/tasks", 308),
  );

  expect(response.status).toBe(308);
  expect(response.headers.get("location")).toBe("http://app.test/tasks");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
});
