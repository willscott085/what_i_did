/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_APP_NAME: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare global {
  /** Set by `define` in vite.config.ts. */
  const __BUILD_ID__: string;

  namespace NodeJS {
    interface ProcessEnv {
      readonly API_URL: string;
      readonly NODE_ENV: "development" | "production" | "test";
    }
  }
}

export {};
