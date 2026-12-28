# Copilot Instructions for what_i_did

> **Master plan**: See `.github/PLAN.md` for the full iterative implementation plan and current phase status.

## Context

**whatIdid** is a personal task tracker, notes system, and reminder app with AI-powered features. Built with React 19, TypeScript, and TanStack Start as a full-stack framework. The app uses a **unified `items` table** — tasks, notes, and events (reminders) are all items differentiated by a `type` column. Schedules (reminder timing, recurrence) attach to any item. Check `.github/PLAN.md` for the current phase.

### Tech Stack

- **Language:** TypeScript (strict mode)
- **Framework:** React 19 (functional components, hooks), TanStack Start (full-stack)
- **Routing:** TanStack Router (file-based routes in `src/routes/`)
- **Data Fetching:** TanStack React Query (queries, mutations, optimistic updates)
- **Forms:** TanStack React Form (`TaskItem`); the dialogs use `useState`
- **Database:** PostgreSQL via Drizzle ORM
- **Styling:** Tailwind CSS 4, class-variance-authority
- **UI Primitives:** Radix UI (select, checkbox, popover, tooltip, etc.), vaul for drawers and dialogs
- **Drag & Drop:** dnd-kit (core, sortable)
- **Testing:** Vitest, React Testing Library, MSW (mocking)
- **Linting/Formatting:** ESLint, Prettier
- **Build Tooling:** Vite
- **PWA:** Hand-rolled service worker (`public/sw.js`) for push notifications and update prompt
- **AI:** `AIProvider` interface in `src/features/ai/`; xAI is the only implementation

## Architecture

### Data Flow

1. **Route loaders** pre-fetch data via `ensureQueryData` with React Query options
2. **Components** consume data via `useQuery` / `useSuspenseQuery`
3. **Mutations** that change visible state use optimistic updates: cancel in-flight queries → update cache → revalidate on settle
4. **Server functions** (`createServerFn`) handle all data access — these run server-side and call the database directly via Drizzle

### Feature Structure

Feature domains live in `src/features/{domain}/`, using these files as needed:

- `types.ts` — TypeScript types
- `server.ts` — Server functions (data access layer)
- `queries.ts` — React Query options (queryKey, queryFn wrapping server functions)
- `mutations.ts` — React Query mutations with optimistic updates
- `consts.ts` — Query keys and constants

### Server Functions Pattern

```typescript
export const myFunction = createServerFn({ method: "GET" })
  .inputValidator(
    z.object({
      /* zod schema */
    }),
  )
  .handler(async ({ data }) => {
    // Direct database access via Drizzle — no HTTP calls
    return db.select().from(table).where(eq(table.id, data.id));
  });
```

### Database Pattern (Drizzle + PostgreSQL)

- Schema defined in `src/db/schema.ts`
- Drizzle client singleton in `src/db/index.ts`
- Migrations managed via `drizzle-kit` (`pnpm db:generate`, `pnpm db:migrate`)
- Owning tables (`items`, `tags`, `pushSubscriptions`, `notificationDeliveries`) have a `userId` column (multi-user ready, hardcoded '1' for now); `schedules`, `itemTags`, `itemMetadata` and `scheduleHistory` do not
- **Unified `items` table** — single table with `type` column (`task` | `note` | `event`). One `itemTags` junction table, one `itemMetadata` table. `schedules` table attaches to any item for reminder timing and recurrence.
- **ID prefixes** — `tsk_` (task), `nte_` (note), `evt_` (event), `sch_` (schedule), `shx_` (schedule history)
- **Per-type server functions** — `features/tasks/`, `features/notes/`, `features/events/` query the `items` table themselves, filtered by `type`. `features/items/` holds the query helpers they share; it exports no server functions
- **Dates** are `text`: `items.date` is `YYYY-MM-DD`, timestamps are ISO 8601. "Today" comes from the browser's time zone (`tz` cookie, `src/utils/request-time-zone.ts`)

## File & Folder Organization

- `src/features/{domain}/` — Feature modules (items, tasks, tags, notes, events, schedules, ai)
- `src/features/items/` — Query helpers and types shared by all item types
- `src/features/schedules/` — Reminder timing, recurrence (RRULE), push notifications
- `src/components/` — Shared UI components
- `src/components/ui/` — Primitive UI components (button, drawer, input, etc.)
- `src/routes/` — File-based routes (TanStack Router)
- `src/db/` — Database schema, client, and seed data
- `src/utils/` — Shared utilities
- `src/hooks/` — Custom React hooks
- `src/styles/` — Global CSS and theming
- `src/tests/` — Test setup and mocks
- `src/config/` — Environment configuration (server/client split)
- `public/` — Static assets, PWA icons, web manifest

## Code Style

- Prettier defaults: 2 spaces, double quotes, semicolons, trailing commas
- Prefer `const` and `let` over `var`
- Named exports; avoid default exports unless a tool requires one
- PascalCase for components and types, camelCase for variables and functions
- Prefer early returns for guard clauses
- Keep files focused — one server function group per feature
- Multiple components per file are fine for local/helper components; extract to a separate file when reused elsewhere

## Styling & Design Tokens

- Use Tailwind CSS for all styling — no inline styles
- Use utility classes, with `cva` (class-variance-authority) for component variants
- Use `cn` from `~/utils/utils` for class composition
- Dark mode follows `prefers-color-scheme`; colors are OKLCH
- Responsive design: mobile-first approach
- **Design tokens**: All colors, spacing, typography, and elevation are defined as CSS custom properties in `src/styles/tokens/`
  - **Primitives** (`primitive.css`): Raw OKLCH palette values
  - **Semantic** (`semantic.css`): Role-based aliases (e.g., `--color-surface`, `--color-interactive`)
  - **Component** (`component.css`): Optional component-level tokens
- Never use hardcoded color values in components — always reference semantic tokens via Tailwind classes (`bg-background`, `text-foreground`, etc.)
- To create a new theme, add a new CSS selector (e.g., `.theme-nord`) that remaps semantic tokens to different primitives

## Testing

- **Unit/Integration**: Vitest + React Testing Library
- Place unit tests next to the code under test
- Server functions run against PGlite with the real migrations: see `src/tests/server-harness.ts`
- **E2E**: Playwright (Chromium, WebKit) — tests live in `e2e/`
- Checks: `pnpm lint`, `pnpm typecheck`, `pnpm test --run`. E2E: `pnpm test:e2e`, E2E UI: `pnpm test:e2e:ui`
- Do not commit `.only` in tests
- Dev container (`.devcontainer/`) provides a reproducible environment with Playwright browsers pre-installed

## Environment & Configuration

- See the README for every variable and which scripts load `.env` files
- Never commit secrets or credentials (especially AI API keys)
- Server env vars are validated by `src/config/env.schema.mjs` (shared with `boot.mjs`) and read through `serverEnv` in `src/config/env.server.ts`; an empty string counts as unset
- Client env vars (`VITE_*`) are in `src/config/env.client.ts` and are fixed at build time
- Document new environment variables in the README

## Key Conventions

- All data mutations go through server functions — never call the DB from client code
- Use Zod for input validation on all server functions
- **Auth** — production sits behind Cloudflare Access; the app has no login of its own. It has one user, `"1"`. A `userId` sent by the client is not proof of identity: never treat it as authorization. Existing server functions that take one as input are legacy; identity belongs on the server.
- **Scope by user** — filter every read and write by `userId`, joining through `items.userId` where the table has no such column (`schedules`, `itemTags`, `itemMetadata`, `scheduleHistory`).
- React Query keys follow the pattern in each `consts.ts`: `{ all: [domain], byId: [domain, id], byDate: [domain, "byDate", date] }`
- Components that need hydration-awareness use `useEffect` state guard
- Drag-and-drop components use dnd-kit with `useSortable` hook per item
- **Finishing a (sub)phase** — when you complete a phase or sub-phase from `.github/PLAN.md`, the reply that announces completion MUST include a "How to test" section alongside the summary of changes. Cover: setup (seed / route to open), numbered user actions, expected results, and any cleanup. Keep it scoped to the delta introduced by the phase.
- **PWA**: The app is a Progressive Web App with a hand-rolled service worker at `public/sw.js` (copied to `.output/public/` during build). It handles `push` / `notificationclick` events and does not cache assets. The `ReloadPrompt` component in `src/components/ReloadPrompt.tsx` registers the SW (in dev too) and prompts for a reload when `/version.json` reports a newer build id than the running client.
