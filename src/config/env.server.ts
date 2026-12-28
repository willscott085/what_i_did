import { parseServerEnv } from "./env.schema.mjs";

export const serverEnv = (() => {
  if (typeof window !== "undefined") {
    throw new Error("serverEnv imported in a client bundle");
  }

  return parseServerEnv(process.env);
})();
