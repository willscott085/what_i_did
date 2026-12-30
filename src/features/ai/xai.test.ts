import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { XAI_URL, xaiReply } from "~/tests/mock/handlers";
import { server } from "~/tests/mock/node";
import { XAIProvider } from "./xai";

const provider = new XAIProvider("test-key");

const replyWith = (content: string) =>
  server.use(http.post(XAI_URL, () => xaiReply(content)));

/** Answers the next request and records it. */
function capture() {
  const sent: { authorization?: string | null; user?: string } = {};
  server.use(
    http.post(XAI_URL, async ({ request }) => {
      const body = (await request.json()) as {
        messages: { role: string; content: string }[];
      };
      sent.authorization = request.headers.get("authorization");
      sent.user = body.messages.find((m) => m.role === "user")?.content;
      return xaiReply("[]");
    }),
  );
  return sent;
}

describe("generateTitle", () => {
  it("returns the trimmed reply", async () => {
    replyWith("  Garden watering\n");
    expect(await provider.generateTitle("Water the garden")).toBe(
      "Garden watering",
    );
  });

  it("falls back to Untitled when there is no reply", async () => {
    server.use(http.post(XAI_URL, () => HttpResponse.json({ choices: [] })));
    expect(await provider.generateTitle("Water the garden")).toBe("Untitled");
  });

  it("sends the key and at most 1000 characters of the note", async () => {
    const sent = capture();
    await provider.generateTitle("x".repeat(5000));

    expect(sent.authorization).toBe("Bearer test-key");
    expect(sent.user?.match(/x+/g)?.at(-1)).toHaveLength(1000);
  });
});

describe("generateKeywords", () => {
  it.each([
    ["a JSON array", '["garden","heat"]', ["garden", "heat"]],
    ["values that are not text", '["garden",1,null]', ["garden"]],
    ["a comma-separated list", "garden, heat,, ", ["garden", "heat"]],
    ["JSON that is not a list", '{"a":1}', []],
  ])("reads %s", async (_name, reply, expected) => {
    replyWith(reply);
    expect(await provider.generateKeywords("Water the garden")).toEqual(
      expected,
    );
  });
});

it.each(["generateTitle", "generateKeywords"] as const)(
  "%s rejects when the API fails",
  async (method) => {
    server.use(
      http.post(XAI_URL, () => new HttpResponse(null, { status: 429 })),
    );
    await expect(provider[method]("Water the garden")).rejects.toThrow("429");
  },
);
