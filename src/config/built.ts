/**
 * True in the output of `vite build`, whatever NODE_ENV says then or later.
 * `import.meta.env.PROD` follows NODE_ENV, which `.env` can set. A module of
 * its own, so that a test can mock it.
 */
export const isBuilt: boolean = __BUILT__;
