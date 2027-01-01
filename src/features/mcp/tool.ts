import type {
  CallToolResult,
  McpServer,
  ToolAnnotations,
} from "@modelcontextprotocol/server";
import type z from "zod";
import { trackRequest } from "~/config/shutdown";
import { redactDbError } from "~/db/errors";
import { dateInZone } from "~/utils/time-zone";
import { recordRead } from "./reads";

const CALLS_PER_MINUTE = 120;
/** Each call holds a database connection, and the app needs the rest. */
const CALLS_AT_ONCE = 3;
const MINUTE_MS = 60_000;

/** What the tools of one request share. */
export type ToolContext = {
  server: McpServer;
  /** The client ID of a service token, or `user`. For the log. */
  actor: string;
  /** IANA zone of "today" and of times without an offset. */
  timeZone: string;
};

/** A mistake by the agent. The message goes to it, so it must hold no content. */
export class ToolError extends Error {}

/**
 * Add a tool to a server. Every tool goes through here, so that each call is
 * limited, logged, finished before a shutdown, and keeps the details of an
 * unexpected error to itself.
 */
export function addTool<Input extends z.ZodObject>(
  { server, actor, timeZone }: ToolContext,
  name: string,
  config: {
    title: string;
    description: string;
    inputSchema: Input;
    annotations: ToolAnnotations;
  },
  run: (input: z.output<Input>, today: string) => Promise<object>,
) {
  const call = async (input: z.output<Input>): Promise<CallToolResult> => {
    const label = `${name} by ${actor}`;
    // Refused, not queued, so a waiting call holds nothing.
    if (runningCalls >= CALLS_AT_ONCE) {
      console.warn(`[mcp] Refused ${label}: too many calls at once`);
      return failure(
        `Too many calls at once: at most ${CALLS_AT_ONCE}. Try again when one is done.`,
      );
    }
    if (!takeCall()) {
      console.warn(`[mcp] Refused ${label}: too many calls`);
      return failure(
        `Too many calls: at most ${CALLS_PER_MINUTE} a minute. Wait a minute, then try again.`,
      );
    }

    runningCalls++;
    // Set once the tool has succeeded with the id, so that it is a real one.
    let id = "";
    try {
      // Postgres takes no NUL in a string.
      if (Object.values(input).some((value) => String(value).includes("\0"))) {
        throw new ToolError("Text must not contain NUL characters");
      }
      const today = dateInZone(new Date(), timeZone);
      const result = await run(input, today);
      id = loggableId(input);
      if (config.annotations.readOnlyHint) recordRead(actor);
      return text(JSON.stringify({ today, timeZone, ...result }));
    } catch (err) {
      if (err instanceof ToolError) return failure(err.message);
      console.error(`[mcp] ${label} failed:`, redactDbError(err));
      return failure("The tool failed. The server's log says why.");
    } finally {
      runningCalls--;
      console.info(`[mcp] ${name}${id} by ${actor}`);
    }
  };

  // An older client has its response, a stream, before the tool is done.
  server.registerTool<z.ZodObject, z.ZodObject>(name, config, (input) =>
    trackRequest(() => call(input as z.output<Input>)),
  );
}

let runningCalls = 0;
const takeCall = perMinute(CALLS_PER_MINUTE);

/** Returns a function that counts one, unless the last minute has had `max`. */
export function perMinute(max: number): () => boolean {
  let recent: number[] = [];
  return () => {
    const now = Date.now();
    recent = recent.filter((time) => time > now - MINUTE_MS);
    if (recent.length >= max) return false;
    recent.push(now);
    return true;
  };
}

/** The agent chooses the id, so check its shape too. */
function loggableId(input: object): string {
  const id = "id" in input ? input.id : undefined;
  return typeof id === "string" && /^[\w-]{1,64}$/.test(id) ? ` ${id}` : "";
}

function text(value: string): CallToolResult {
  return { content: [{ type: "text", text: value }] };
}

function failure(message: string): CallToolResult {
  return { ...text(message), isError: true };
}
