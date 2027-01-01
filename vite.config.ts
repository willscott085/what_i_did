/// <reference types="vitest" />

import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { configDefaults, defineConfig } from "vitest/config";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";
import { SECURITY_HEADERS } from "./src/config/security-headers";

// One id per build, shared by every bundle it produces. The running client
// compares it with `version.json` to notice a new deploy.
const buildId = (process.env.BUILD_ID ||= String(Date.now()));

export default defineConfig(({ command }) => ({
  define: {
    __BUILD_ID__: JSON.stringify(buildId),
    __BUILT__: JSON.stringify(command === "build"),
  },
  resolve: {
    tsconfigPaths: true,
  },
  server: {
    port: 55001,
  },
  plugins: [
    tanstackStart(),
    // It would load and run the server entry during unit tests.
    !process.env.VITEST &&
      nitro({
        plugins: ["./src/nitro-plugin.ts"],
        // For static files, which are served before `src/server.ts`.
        routeRules: { "/**": { headers: SECURITY_HEADERS } },
      }),
    viteReact(),
    tailwindcss(),
    {
      name: "version-json",
      generateBundle() {
        if (this.environment.name !== "client") return;
        this.emitFile({
          type: "asset",
          fileName: "version.json",
          source: JSON.stringify({ buildId }),
        });
      },
    },
    // TanStack Start pre-bundles React, which gives tests a second copy of it.
    !!process.env.VITEST && {
      name: "vitest-no-prebundle",
      enforce: "post",
      configEnvironment: (_name, config) => {
        config.optimizeDeps = { noDiscovery: true, include: [] };
      },
    },
  ],
  optimizeDeps: {
    include: ["rrule"],
  },
  ssr: {
    noExternal: ["rrule"],
  },
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: "./src/tests/setup.ts",
    exclude: [...configDefaults.exclude, "e2e/**"],
    // TanStack Start records server function ids while it compiles them, which a
    // cached transform would skip.
    fsModuleCache: false,
    // Lets a test run the real request handler, which imports virtual modules.
    server: { deps: { inline: [/@tanstack\/(react-start|start-)/] } },
  },
}));
