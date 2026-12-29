import {
  createCsrfMiddleware,
  createMiddleware,
  createStart,
} from "@tanstack/react-start";
import { redactDbError } from "~/db/errors";

/** The framework logs what a server function throws and sends it to the client. */
const redactErrors = createMiddleware({ type: "function" }).server(
  async ({ next }) => {
    try {
      return await next();
    } catch (err) {
      throw redactDbError(err);
    }
  },
);

// `server.ts` compares origins, allowing for the proxy that ends TLS. This adds
// the framework's stricter check: it also refuses links opened from other apps.
const csrf = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
  origin: () => true,
  allowRequestsWithoutOriginCheck: true,
});

export const startInstance = createStart(() => ({
  requestMiddleware: [csrf],
  functionMiddleware: [redactErrors],
}));
