/// <reference types="vitest" />

import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { configDefaults, defineConfig } from "vitest/config";
import tsConfigPaths from "vite-tsconfig-paths";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";

export default defineConfig({
  server: {
    port: 55001,
    host: true,
  },
  plugins: [
    tsConfigPaths({
      projects: ["./tsconfig.json"],
    }),
    tanstackStart(),
    nitro(),
    viteReact(),
    tailwindcss(),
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
  },
});
