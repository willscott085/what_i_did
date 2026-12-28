// @vitest-environment node
import { isCrossOriginWrite } from "./same-origin";

type Case = [string, Record<string, string>, boolean];

it.each<Case>([
  ["same-origin", { "sec-fetch-site": "same-origin" }, false],
  ["typed by the user", { "sec-fetch-site": "none" }, false],
  ["cross-site", { "sec-fetch-site": "cross-site" }, true],
  ["same-site", { "sec-fetch-site": "same-site" }, true],
  [
    "cross-site despite a matching origin",
    {
      "sec-fetch-site": "cross-site",
      origin: "https://app.test",
      host: "app.test",
    },
    true,
  ],
  ["matching host", { origin: "https://app.test", host: "app.test" }, false],
  [
    "matching port",
    { origin: "http://app.test:3000", host: "app.test:3000" },
    false,
  ],
  [
    "proxied host",
    {
      origin: "https://app.test",
      host: "app:3000",
      "x-forwarded-host": "app.test",
    },
    false,
  ],
  ["other host", { origin: "https://evil.test", host: "app.test" }, true],
  ["other port", { origin: "http://app.test:81", host: "app.test" }, true],
  ["subdomain", { origin: "https://a.app.test", host: "app.test" }, true],
  ["null origin", { origin: "null", host: "app.test" }, true],
  ["not from a browser", {}, false],
])("POST %s", (_name, headers, refused) => {
  const request = new Request("http://app.test/", { method: "POST", headers });

  expect(isCrossOriginWrite(request)).toBe(refused);
});

it.each([
  ["GET", false],
  ["HEAD", false],
  ["OPTIONS", false],
  ["PUT", true],
  ["PATCH", true],
  ["DELETE", true],
])("cross-site %s refused: %s", (method, refused) => {
  const request = new Request("http://app.test/", {
    method,
    headers: { "sec-fetch-site": "cross-site" },
  });

  expect(isCrossOriginWrite(request)).toBe(refused);
});
