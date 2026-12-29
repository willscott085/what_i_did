---
applyTo: "**/*.test.*"
---

# Testing Instructions

## Framework

- Vitest as test runner, React Testing Library for component tests
- PGlite for tests that need SQL

## Conventions

- Place test files next to the code under test
- Name test files `{name}.test.ts` or `{name}.test.tsx`
- Do not commit `.only`
- Use `describe` blocks to group related tests
- Use clear test names: `it('should create a task with valid input')`

## Testing Server Functions

- Use `src/tests/server-harness.ts`: PGlite with the real migrations, never a real database
- Add `// @vitest-environment node`, `vi.mock("~/db", () => import("~/tests/server-harness"))`, and load functions with `loadServerFns`; see `src/features/schedules/server.test.ts`
- Test input validation and the rows that result, not the Drizzle calls

## Testing Components

- Render with `render()` from React Testing Library
- Query elements by role, label, or text — avoid `data-testid` unless necessary
- Use `userEvent` for interactions (click, type, etc.)
- Wrap async operations in `waitFor()`
- For components that use React Query, wrap in `QueryClientProvider` (see `src/tests/TestUtils.tsx`)

## Testing Mutations

- Verify optimistic updates update the cache correctly
- Verify rollback on error
- Mock server functions, don't test the network layer

## E2E Testing (Playwright)

- Playwright for end-to-end tests across Chromium and WebKit
- E2E tests live in `e2e/` at the project root — not in `src/tests/`
- Name test files `{feature}.spec.ts`
- Use `test` and `expect` from `@playwright/test`
- Use page object pattern for complex flows
- Prefer `getByRole`, `getByLabel`, `getByText` locators — avoid CSS selectors
- Run with `pnpm test:e2e` or `pnpm test:e2e:ui` for the interactive UI
- Dev server starts automatically via `webServer` config in `playwright.config.ts`
- Keep E2E tests focused on critical user flows — don't duplicate unit test coverage

## Setup

- Global setup in `src/tests/setup.ts`
- Test utilities in `src/tests/TestUtils.tsx`
- MSW handlers in `src/tests/mock/handlers.ts`
- Playwright config in `playwright.config.ts`
- Dev container (`.devcontainer/`) has Playwright browsers pre-installed
