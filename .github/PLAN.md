# whatIdid — Master Implementation Plan

> **How to use this file**: This plan drives iterative development. Each phase is implemented one at a time, committed in small batches. AI assistants should read this file at the start of every session to understand current state. Update the status checkboxes and notes as work progresses.

### Finishing a (sub)phase

At the end of every phase or sub-phase, the assistant's reply must include a **"How to test"** section alongside the summary of changes. This lets the user manually verify the new functionality before the next phase starts. Each section should contain:

- **Setup** — any prerequisite steps (e.g. `pnpm db:seed`, visiting a route, enabling a flag).
- **Steps to verify** — a numbered list of concrete user actions (click X, type Y, expect Z).
- **Expected results** — what the user should see / what state should persist.
- **Cleanup (if any)** — how to undo demo data so the next phase starts clean.

Keep it short and focused on the delta introduced by the phase — don't re-describe existing behavior.

## Current Status (30 December 2026)

| Phase                   | Status                                       |
| ----------------------- | -------------------------------------------- |
| 1 to 6F                 | Done                                         |
| 7: Notes and AI         | Done                                         |
| 8: Unified items        | Done                                         |
| 9: Reminders            | Done                                         |
| 10: Keyboard shortcuts  | Not started                                  |
| 11: Mobile              | Built; only checks on a real iPhone are open |
| 12: Multi-user and auth | Future                                       |
| 13: Loose features      | Open list; add ideas here at any time        |
| 14: Agent access (MCP)  | Planned                                      |

**Outside the phases:** an architecture review with fixes (PR #26), then dependency upgrades including Vite 8, zod 4 and Vitest 5 (PRs #27 to #31). `src/config/env.client.ts` is now `env.public.ts`.

## Key Decisions

| Decision        | Choice                                                     | Rationale                                                                                                                                                                                                            |
| --------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend         | TanStack Start server functions + Drizzle ORM + PostgreSQL | No separate API framework — server functions already exist, just swap data layer                                                                                                                                     |
| ORM             | Drizzle                                                    | Lightweight, type-safe, SQL-like syntax                                                                                                                                                                              |
| Database        | PostgreSQL (via docker-compose)                            | Relational, full-text search built-in, dev container provides it                                                                                                                                                     |
| Data Model      | **Unified `items` table** with `type` column               | Tasks, notes, and events are all "titled things with content, a date, and tags". Behavioral differences via `type` column + conditional UI. One tag junction, one metadata table, simpler queries, future types free |
| Scheduling      | **`schedules` table** attached to any item                 | Reminders/recurrence are orthogonal to item type. A schedule attaches to any item — `cloneOnFire` for task-generating reminders, plain notify for events                                                             |
| AI Provider     | Provider-agnostic abstraction                              | Start with xAI/Grok, design to swap to OpenAI/Ollama/Anthropic. Uses `openai` SDK with custom base URL                                                                                                               |
| AI Notes        | Metadata table + PostgreSQL full-text search               | AI generates title (if none given) + keywords on save. `tsvector`/`tsquery` for search, no embeddings yet                                                                                                            |
| Auth            | Deferred (Phase 10)                                        | userId column baked in from day one, hardcode '1' for now                                                                                                                                                            |
| Tags            | Flat tag system                                            | Tags are the sole organizational mechanism — flexible, orthogonal, many-to-many                                                                                                                                      |
| Notes Format    | Tiptap rich text editor, stored as markdown                | Tiptap for editing, markdown for portable storage and full-text indexing                                                                                                                                             |
| Deployment      | Local only for now                                         | Docker Compose with PostgreSQL, simple local setup                                                                                                                                                                   |
| Codebase        | Evolve existing — don't start fresh                        | Reuse TanStack Start, React Query, dnd-kit, Tailwind foundations                                                                                                                                                     |
| Testing         | Vitest (unit/integration) + Playwright (E2E)               | Vitest already set up; Playwright pairs well with Vite stack, cross-browser, great TypeScript support                                                                                                                |
| Dev Environment | Dev container (Docker)                                     | Reproducible setup, Playwright browsers pre-installed, Codespaces-ready                                                                                                                                              |

### Simplification Decisions (Post-Phase 5)

- **Priority categories removed** — original plan had configurable priority categories (Business-Critical, Momentum Builders, etc.). Simplified to just tags for organization.
- **Recurrence removed from tasks** — tasks use `startDate` only. Recurrence lives in the `schedules` system (Phase 9) — schedules with `cloneOnFire` create fresh tasks on a schedule.
- **Lists removed** — `lists` and `listItems` tables were never implemented. Backlog + day view replaces static lists.
- **`dueDate` → `startDate`** — renamed to better reflect the concept: the day a task appears in your day view.

### Architectural Pivot (Post-Phase 7)

- **Unified `items` table** — tasks, notes, and events (reminders) were originally separate tables (`tasks`, `notes`). In Phase 8 we migrate to a single `items` table with a `type` column (`task` | `note` | `event`). This halves the schema, eliminates duplicate junction tables, and makes tag pages/day views trivial (one query instead of UNION across tables). Separate pages and UI components remain — the unification is at the data layer.
- **`schedules` replaces `reminders`** — scheduling (reminder times, RRULE recurrence, snooze) is orthogonal to item type. A `schedules` table attaches to any item. Event items + schedule = timed notification. Task items + schedule + `cloneOnFire` = recurring task generation.
- **One junction table** — `itemTags` replaces `taskTags` + `noteTags`. Same tag pool, single query.
- **One metadata table** — `itemMetadata` replaces `noteMetadata`. AI-generated keywords/embeddings can apply to any item type.

### When Adding a New Feature

Before merging a new feature, walk through this checklist:

- **Focus-refresh invalidation** — [`src/routes/_app.tsx`](../src/routes/_app.tsx) invalidates the query-key prefixes listed in [`TIME_SENSITIVE_QUERY_KEYS`](../src/features/queryKeys.ts) on window focus and visibility change. If your feature introduces a new top-level query key whose data goes stale with time (date rollover, relative timestamps, scheduled state) add your feature's `*QueryKeys.all` to that registry. Don't add stable/reference data (tags, user settings) — it wastes network on every refocus.
- **Time-sensitive UI** — components that render relative time strings (`"in 2 minutes"`, `"Overdue"`) must subscribe to [`useNow`](../src/hooks/useNow.ts) or they will show stale text until the next query invalidation.
- **Query keys** — put new keys in `src/features/{domain}/consts.ts` following the existing `{ all, byId, byX }` shape so prefix-based invalidation keeps working.
- **Server functions** — Zod input validation, `userId` filter on every query, no DB access outside `*/server.ts`.
- **Dialogs in Vaul drawers** — native popovers (`datetime-local`, custom menus) get eaten by Vaul's pointer interception. Use our own popover-based primitives (e.g. [`DateTimePicker`](../src/components/DateTimePicker.tsx)) or add `data-vaul-no-drag` to the container.

---

## Phase 1: AI Scaffolding & Plan ✅

> Create LLM configuration files for consistent AI-assisted development.

- [x] Update `.github/copilot-instructions.md` with current architecture
- [x] Create `.github/PLAN.md` (this file)
- [x] Create `.cursorrules` for Cursor AI compatibility
- [x] Update `.vscode/settings.json` with Copilot preferences
- [x] Create `.github/prompts/` — reusable prompt templates
- [x] Create `.github/instructions/` — file-scoped instruction files

**No application code changes in this phase.**

---

## Phase 2: Dev Container & E2E Setup ✅

> Reproducible dev environment with Docker and Playwright E2E testing infrastructure.

- [x] Create `.devcontainer/devcontainer.json`:
  - Base image: `mcr.microsoft.com/playwright:v1.52.0-noble` (includes Node.js 22 + Playwright browsers)
  - Install pnpm globally
  - Post-create command: `pnpm install`
  - VS Code extensions: ESLint, Prettier, Tailwind CSS IntelliSense, Tailwind Class Sorter, Playwright Test, Pretty TypeScript Errors, GitHub Copilot Chat, GitHub Actions, GitLens, SQLite Viewer
  - Port forwarding: 55001 (dev server)
  - Set `remoteUser` to `pwuser`
- [x] Install Playwright: `pnpm add -D @playwright/test`
- [x] Create `playwright.config.ts`:
  - Base URL: `http://localhost:55001`
  - Web server command: `pnpm dev` with auto-wait
  - Projects: Chromium, WebKit
  - Reporter: HTML + list
  - Test directory: `e2e/`
  - Retries: 1 on CI, 0 locally
- [x] Create `e2e/` directory with a smoke test (`e2e/smoke.spec.ts`):
  - Navigate to `/`, verify page loads
  - Basic interaction (e.g., task list renders)
- [x] Add scripts to `package.json`: `test:e2e`, `test:e2e:ui`
- [x] Add `e2e/test-results/`, `playwright-report/`, `blob-report/` to `.gitignore`
- [x] Fix `src/tests/TestUtils.tsx` — add `QueryClientProvider` wrapper for component tests
- [x] Audit and update dependencies to known-compatible versions (React 19, TanStack Start/Router/Query, Vite, Tailwind CSS 4, dnd-kit, Vitest, MSW, etc.) — resolve any peer dependency conflicts
- [x] **Verify**: `pnpm test` (unit) and `pnpm test:e2e` (E2E) both pass
- [x] **Verify**: Dev container builds and runs successfully

### Outputs

- `.devcontainer/devcontainer.json`
- `playwright.config.ts`
- `e2e/smoke.spec.ts`
- Updated `src/tests/TestUtils.tsx`

---

## Phase 3: Backend Migration (Foundation) ✅

> Replace json-server with PostgreSQL + Drizzle ORM. All existing functionality must keep working.

- [x] Install `drizzle-orm`, `postgres`, `drizzle-kit`
- [x] Create `drizzle.config.ts` at project root
- [x] Create `src/db/schema.ts` — tables:
  - `tasks`: id, title, notes, dateCreated, dateCompleted, startDate, userId, parentTaskId (subtasks), sortOrder
  - `tags`: id, name, description, color, userId, dateCreated, updatedAt
  - `taskTags`: taskId, tagId (junction table, CASCADE deletes)
- [x] Create `src/db/index.ts` — Drizzle client singleton
- [x] Create `src/db/seed.ts` — seed script (sample tasks, tags, task-tag relationships)
- [x] Create `src/db/migrate.ts` — migration runner script
- [x] Add scripts to `package.json`: `db:generate`, `db:migrate`, `db:seed`, `db:studio`
- [x] Generate initial migration, run it, seed data
- [x] Swap `src/features/tasks/server.ts` — replace axios calls with Drizzle queries
- [x] Update `src/features/tasks/types.ts` — Task type with startDate, subtaskCount, tags
- [x] Remove `json-server`, `redaxios` from dependencies
- [x] Update `start` script in `package.json` (just `vite dev`, no more json-server)
- [x] Update `.env` — remove API_URL
- [x] Update `src/config/env.server.ts` — remove API_URL reference
- [x] Update MSW handlers in `src/tests/mock/handlers.ts` for new data shapes
- [x] **Verify**: `pnpm typecheck` passes
- [x] **Verify**: `pnpm test` passes

### Outputs

- `src/db/schema.ts`, `src/db/index.ts`, `src/db/seed.ts`
- `drizzle.config.ts`
- Updated server functions (Drizzle instead of axios)
- PostgreSQL database provided by docker-compose service

---

## Phase 4: Design Tokens & Theming ✅

> Formalize the CSS custom property system into a structured design token architecture so the entire theme can be swapped by changing one set of tokens.

- [x] Define token taxonomy in `src/styles/tokens/`:
  - `primitive.css` — Raw OKLCH palette values (e.g., `--primitive-slate-900`, `--primitive-blue-500`)
  - `semantic.css` — Semantic aliases that map primitives to roles (e.g., `--background`, `--foreground`, `--destructive`, `--destructive-foreground`)
  - `component.css` — Optional component-level tokens for complex patterns (e.g., `--task-drag-handle`, `--overlay-bg`)
  - `scale.css` — Non-color foundational scales (spacing, typography, elevation)
- [x] Restructure `src/styles/app.css`:
  - Import token layers in order: primitives → scale → semantic → component
  - Move existing `:root` and `.dark` custom properties into token files
  - `@theme inline` block bridges semantic + scale tokens into Tailwind
  - No hardcoded OKLCH values in component code
- [x] Define light and dark themes as token sets:
  - `:root` (light) and `.dark` selectors map semantic tokens to different primitives
  - System preference detection via inline script — `prefers-color-scheme` toggles `.dark` class on `<html>`
  - Live updates when OS preference changes (`matchMedia` change listener)
  - Easy to add new themes by creating a new selector (e.g., `.theme-solarized`, `.theme-nord`)
- [x] Add spacing, typography, and elevation tokens:
  - `--spacing-xs` through `--spacing-2xl` (consistent scale)
  - `--font-size-xs` through `--font-size-2xl`, `--font-weight-normal/medium/semibold/bold`
  - `--shadow-sm` through `--shadow-xl` (elevation levels, bridged into Tailwind)
  - `--radius` tokens (already in place)
- [x] Audit all existing components and `app.css`:
  - No hardcoded color values remain (`bg-gray-50`, `text-white`, etc. all replaced)
  - All UI primitives in `src/components/ui/` reference semantic tokens
  - `TaskItem.tsx` uses component tokens (`--task-drag-handle`) instead of direct semantic refs
  - `button.tsx` destructive variant uses `text-destructive-foreground` (new token)
- [x] Document the token system in `src/styles/README.md`:
  - Token naming convention and layer taxonomy
  - How to create a new theme
  - How to add new tokens
- [x] **Verify**: Light/dark mode follows system preference — all components respect tokens
- [x] **Verify**: No hardcoded color values remain in component files (grep audit clean)
- [x] **Verify**: `pnpm typecheck`, `pnpm test`, `pnpm test:e2e` all pass

### Outputs

- `src/styles/tokens/` — primitive, scale, semantic, and component token files
- Restructured `src/styles/app.css` with `@theme inline` bridge
- `src/styles/README.md` — theming documentation
- System-based dark/light mode in `src/routes/__root.tsx` (inline script, no FOUC)
- All components use token-based classes

---

## Phase 5: Task System Core ✅

> CRUD for tasks, tags, and subtasks. Tags are the sole organizational mechanism.

- [x] Create `src/features/tags/` — types, server, queries, mutations, consts
  - CRUD server functions for tags
  - Tag creation inline (type-to-create in multi-select — TagMultiSelect component)
- [x] Expand task server functions:
  - `fetchTasks` — all tasks for user
  - `fetchInboxTasks` — root-level incomplete tasks with startDate ≤ today (auto-rolls forward stale tasks)
  - `fetchCompletedTasks` — all completed tasks, ordered by dateCompleted ASC
  - `fetchTasksForDate` — tasks where startDate falls on a given date
  - `fetchBacklogTasks` — root-level tasks with no startDate
  - `fetchTasksByTag` — all tasks with a specific tag
  - `fetchTaskWithRelations` — single task with full tags + subtasks
  - `fetchSubtasks` — direct children by parentTaskId
  - `createTask` — full creation with tags
  - `updateTask` — full update with tag sync (delete + re-insert in transaction)
  - `deleteTask` — hard delete (subtasks deleted first)
  - `completeTask` — toggle completion with timestamp
  - `updateTaskOrder` / `reorderTasks` — drag-drop ordering
- [x] Build **Create/Edit Task Dialog** (`src/components/TaskDialog.tsx`):
  - Fields: title, start date, tags (TagMultiSelect), notes (textarea)
  - Subtasks list (inline add/complete/delete — SubtaskList component, edit mode only)
  - Radix Dialog wrapper
  - Fetches full task via `fetchTaskQueryOptions(task.id)` when editing to load tags
- [x] Build **SubtaskList** component — single-level only (subtasks cannot have subtasks)
- [x] Build **TagMultiSelect** component — multi-select with inline tag creation
- [x] Update `TaskItem.tsx`:
  - Tag badges before title
  - Subtask count badge with expand/collapse (lazy-load subtasks on expand)
  - Edit button → opens TaskDialog; Delete button → hard delete
  - Notes preview below task title (max 3 lines, `line-clamp-3`, `break-all` for long URLs)
  - URLs in notes auto-linkified (clickable `<a>` tags via `Linkify` component)
  - Notes hidden for completed tasks
  - Click-to-copy on completed tasks (copies title to clipboard with sonner toast)
- [x] Update seed data — tags, task-tag relationships, subtasks
- [x] **Verify**: `pnpm typecheck` passes — zero errors
- [x] **Verify**: `pnpm test` passes — existing unit tests still green
- [x] **Verify**: `pnpm db:seed` runs successfully

### Decisions

- **Task deletion**: Hard delete (no soft delete)
- **Subtask depth**: Single level only (subtasks cannot have subtasks)
- **No priority categories**: Simplified from original plan — tags serve this purpose
- **No recurrence**: Removed from scope — tasks use `startDate` only
- **No lists**: Backlog + day view replaces static lists

### Outputs

- `src/features/tags/` (types, consts, server, queries, mutations)
- `src/components/TaskDialog.tsx`, `SubtaskList.tsx`, `TagMultiSelect.tsx`
- Updated `src/components/TaskItem.tsx`, `src/db/seed.ts`
- Updated `src/features/tasks/` (types, server, consts, queries, mutations)

---

## Phase 6: Calendar + Day View UI ✅

> The main app interface — a mini calendar sidebar with a day view for the selected date.

### Layout

- **Left sidebar** (fixed ~240px, hidden on mobile): 3-month stacked mini calendar (prev/current/next month)
- **Top nav**: Links to Tags and Backlog views
- **Main area** (flex-1, max-w-2xl centered): Day view for the selected date — sortable task list with drag-drop, inline completions, subtask expansion

### 6A: Server Functions & Queries

- [x] Add `fetchTasksForDate` server function — tasks where `startDate` falls on a given calendar day
  - Includes auto-roll-forward of stale tasks (gated to only run when date = today)
- [x] Add `fetchBacklogTasks` server function — root-level tasks with no `startDate`
- [x] Add `fetchTasksByTag` server function — tasks with a specific tag
- [x] Add corresponding query options in `src/features/tasks/queries.ts`
- [x] Add new query keys in `src/features/tasks/consts.ts` (`byDate`, `backlog`, `byTag`)

### 6B: Calendar Component

- [x] Build `src/components/MiniCalendar.tsx` — custom CSS grid, no external dependencies
  - Props: `selectedDate`, `onSelectDate`, `dragOverDate`
  - 3 stacked `MonthGrid` sub-components (prev month, current month, next month)
  - Indicators: **today** (ring), **selected day** (primary bg)
  - Calendar centers on the selected date's month
  - Click a day cell → navigates to `/day/$date`
  - "Today" button to jump back to current date

### 6C: Day View

- [x] Build `src/components/DayView.tsx` — single sortable task list for the selected date
  - Header: formatted date (e.g., "Monday, 14 April 2026") + "+" button → TaskDialog with date pre-filled
  - `SortableTaskList` with drag-drop reordering
  - Completed tasks appear inline with strikethrough styling
  - Incomplete/completed split within the same list

### 6D: Routes

- [x] Create `/day/$date` route (`src/routes/_app/day/$date.tsx`) — date param drives task fetching and page title
- [x] Index route (`/_app/`) redirects to `/day/{today}` via `beforeLoad` + `throw redirect`
- [x] Create `/backlog` route (`src/routes/_app/backlog.tsx`) — tasks with no startDate, sortable
- [x] Create `/tags` route (`src/routes/_app/tags.tsx`) — tag list with search filter
- [x] Create `/tag/$tagId` route (`src/routes/_app/tag/$tagId.tsx`) — tag detail with inline name/description editing, shows tasks with this tag
- [x] Responsive: calendar sidebar `hidden lg:block`, day view full width on mobile

### Decisions

- **No external calendar library** — custom CSS grid keeps bundle small, fully styled with design tokens
- **Calendar centers on selected date's month** — shifts as user navigates
- **URL-driven dates** — `/day/$date` is the source of truth for selected date (no local state)
- **Simplified DayView** — single sortable list per day, no three-panel layout (recent/active/upcoming panels were cut)
- **Scroll-to-navigate removed** — day changes happen via calendar clicks or URL navigation only

### Outputs

- `src/components/MiniCalendar.tsx`
- `src/components/DayView.tsx`
- `src/routes/_app/day/$date.tsx`, `src/routes/_app/backlog.tsx`, `src/routes/_app/tags.tsx`, `src/routes/_app/tag/$tagId.tsx`
- `src/routes/_app/index.tsx` (redirect to today)
- `src/routes/_app.tsx` (app layout with sidebar, nav, dialog state)
- `src/components/AppLayoutContext.tsx` (drag state, default start date, dialog handlers)
- Server functions + query options for by-date, backlog, by-tag queries

---

## Phase 6F: Simplification & Bug Fixes ✅

> Tag fixes, ordering consistency, UX polish, and sonner toast integration.

### Tag Fixes

- [x] Fix `tagNames` subquery in `taskColumns` — Drizzle `${tasks.id}` resolved to unqualified `"id"` in subqueries, causing `GROUP_CONCAT` to always return null. Fixed by hardcoding `"tasks"."id"` in the SQL template.
- [x] Fix `TaskDialog` not loading tags when editing — list queries return plain `Task` objects without tags. Dialog now fetches the full task via `fetchTaskQueryOptions(task.id)` when opened for edit.
- [x] Display tag badges on `TaskItem` — small muted badges rendered before the title input.

### Ordering Consistency

- [x] Standardize completed task ordering — all queries now use `asc(tasks.dateCompleted)` (most recently completed last).
- [x] Remove redundant client-side sort in `SortableTaskList` — was re-sorting completed tasks client-side which conflicted with server order during hydration.

### Side Effect Fix

- [x] Gate `rollForwardStaleTasks()` in `fetchTasksForDate` — only runs when `data.date` equals today. Previously, opening any past date would mutate incomplete tasks' start dates as a side effect.

### UX Improvements

- [x] Click-to-copy on completed tasks — clicking a completed task's label copies text to clipboard with a sonner toast confirmation.
- [x] Install `sonner` toast library — `<Toaster>` added to `__root.tsx` at bottom-center position.
- [x] Native `title` attribute on task title input for browser tooltip on hover.

### Outputs

- Updated: `src/components/TaskItem.tsx`, `src/components/TaskDialog.tsx`, `src/components/SortableTaskList.tsx`
- Updated: `src/features/tasks/server.ts`, `src/features/tasks/queries.ts`, `src/features/tasks/consts.ts`
- Updated: `src/routes/__root.tsx` (sonner Toaster)
- Added dependency: `sonner`

---

## Phase 7: Notes System + AI Integration ✅

> Quick-capture notes with Tiptap editing, AI auto-titling via Grok, and keyword search. Notes share the same tag pool as tasks via a separate `noteTags` junction table. Notes display in day view, tag view, and a dedicated `/notes` route.

### 7A: Database & Feature Scaffold

- [x] Add to `src/db/schema.ts`: — _Replaced by the `items` tables in Phase 8_
  - `notes`: id (`nte_` prefix), content (text, markdown from Tiptap), title (text, nullable — user-provided or AI-generated), date (text, nullable — display date for day view, updated by drag-to-calendar), sortOrder (integer, default 0), userId, dateCreated, dateUpdated
  - `noteTags`: noteId (FK → notes.id CASCADE), tagId (FK → tags.id CASCADE), composite PK — mirrors `taskTags` pattern, same tags pool
  - `noteMetadata`: noteId (FK → notes.id CASCADE, PK — one-to-one), keywords (text, nullable — AI-generated comma-separated search terms), embedding (blob, nullable — future vector search)
- [x] Add relations: `notesRelations` (many noteTags, one noteMetadata), `noteTagsRelations`, `noteMetadataRelations`. Update `tagsRelations` to include `noteTags` — _Replaced by the `items` relations in Phase 8_
- [x] Generate migration (`pnpm db:generate`), run it (`pnpm db:migrate`)
- [x] Create `src/features/notes/` — types, consts, server, queries, mutations
- [x] Update `src/db/seed.ts` with sample notes, note-tag relationships, and noteMetadata

### 7B: Server Functions

- [x] CRUD in `src/features/notes/server.ts`:
  - `fetchNotes(userId, { page, limit })` — paginated, 50/page, ordered by dateUpdated DESC. Returns `{ notes, total, page, totalPages }`
  - `fetchNotesForDate(userId, date)` — notes where `date` = given date, ordered by sortOrder
  - `fetchNotesByTag(userId, tagId)` — notes with a specific tag (mirrors `fetchTasksByTag`)
  - `fetchNote(userId, noteId)` — single note with tags + metadata
  - `createNote({ content, title?, date?, tagIds? })` — creates note + noteTags. Triggers AI processing if title is null
  - `updateNote({ id, content?, title?, date?, tagIds?, sortOrder? })` — tag sync in transaction (same pattern as `updateTask`)
  - `deleteNote(noteId)` — hard delete (CASCADE handles noteTags + noteMetadata)
  - `reorderNotes(noteIds)` — batch reorder by position (mirrors `reorderTasks`)
  - `searchNotes(userId, query, tagIds?)` — PostgreSQL full-text search (`tsvector`/`tsquery`) + optional tag filter
- [x] Set up PostgreSQL full-text search on notes: — _Uses `to_tsvector()` at query time_
  - `tsvector` column on notes or use `to_tsvector()` at query time on content + title + keywords
  - `searchNotes` uses `plainto_tsquery` with `ts_rank` for relevance ranking
  - Combine with tag filtering via `noteTags` join

### 7C: AI Integration (Provider-Agnostic)

- [x] Create `src/features/ai/`: — _Calls the xAI API with `fetch`, not the `openai` package_
  - `types.ts` — `AIProvider` interface: `generateTitle(content)`, `generateKeywords(content)`
  - `xai.ts` — xAI/Grok implementation using `openai` npm package with base URL `https://api.x.ai/v1`
  - `provider.ts` — factory function `getAIProvider()` reads `AI_PROVIDER` env var, returns implementation
  - Easy to add `openai.ts`, `ollama.ts`, `anthropic.ts` by implementing the interface
- [x] Add env vars to `src/config/env.server.ts`: — _Now validated in `src/config/env.schema.mjs`_
  - `AI_API_KEY` (optional — AI features degrade gracefully if missing)
  - `AI_PROVIDER` (optional, default: `xai`)
- [x] `processNoteWithAI(noteId)` server function — fire-and-forget after save:
  - **Title**: only generated if `note.title` is null/empty (user-provided title never overwritten)
  - **Keywords**: always generated — 5-10 terms including synonyms, related concepts, contextual terms
  - Updates `notes.title` (if was null) and `noteMetadata.keywords`
  - Graceful degradation: no API key → skip silently

### 7D: UI Components

- ~~Install Tiptap: `@tiptap/react`, `@tiptap/starter-kit`, `@tiptap/pm`~~ — _Dropped: a Markdown editor (`MarkdownEditor.tsx`) was built instead_
  - Markdown serialization for storage (store as markdown, edit as rich text)
- [x] Build `src/components/NoteItem.tsx` — mirrors TaskItem layout: — _The "Processing..." state is a small spinner next to the note_
  - Drag handle (`GripVertical`, visible on hover — same as TaskItem)
  - Note icon (`StickyNote` or `FileText` from lucide) instead of checkbox
  - Title as primary text (AI-generated or user-provided, "Processing..." while AI pending)
  - Content truncated to 1-2 lines (`line-clamp-2`), chevron expands full content inline
  - Tag badges (same styling as TaskItem)
  - Edit button → NoteDialog, Delete button
- [x] Build `src/components/NoteDialog.tsx` — create/edit dialog: — _Uses `MarkdownEditor`, not Tiptap_
  - Content: Tiptap editor (main field, autofocus)
  - Title: text input (optional — placeholder "AI will generate a title")
  - Date: date input (pre-filled from context)
  - Tags: `TagMultiSelect` (reused directly)
  - On create: save, trigger AI if no title
  - On edit: update, re-trigger AI if content changed and title was AI-generated
- [x] Hot corner button — fixed bottom-right, muted gray, `StickyNote` icon: — _Desktop only_
  - On `/day/$date` → pre-fills date
  - On `/tag/$tagId` → pre-fills tag
  - Keyboard shortcut: Cmd/Ctrl+N with same context rules

### 7E: Routes & View Integration

- [x] Update `src/components/DayView.tsx`:
  - Fetch notes for date alongside tasks
  - Render notes section (each as `NoteItem`) with drag-drop reordering
  - Drag note to calendar date → updates `date` field
- [x] Update `src/routes/_app/tag/$tagId.tsx`:
  - Fetch + render notes by tag alongside tasks
- [x] Add `/notes` route (`src/routes/_app/notes.tsx`):
  - Search bar (full-text search, debounced)
  - Tag filter (multi-select)
  - Paginated note list: 50 per page, ordered by dateUpdated DESC
  - Each result as `NoteItem`
- [x] Update app layout (`src/routes/_app.tsx`):
  - "Notes" nav link
  - Note dialog state in `AppLayoutContext`
  - Hot corner button
  - Cmd/Ctrl+N keyboard shortcut

### 7F: Testing & Verification

- [x] Unit tests: `src/features/notes/mutations.test.ts`, `src/features/ai/xai.test.ts`
- [x] E2E: `e2e/notes.spec.ts` — create note, verify in day view, expand, search — _Also reorder and tag filter_
- [x] **Verify**: `pnpm typecheck`, `pnpm test`, `pnpm test:e2e` all pass
- [x] **Verify**: `pnpm db:seed` creates sample notes with tags and metadata

### Decisions

- **Separate `noteTags` table** — same tags pool as tasks, clean FK constraints, no polymorphic complexity
- **`noteMetadata` table** — isolates AI-generated data (keywords, future embeddings), extensible
- **AI title only if none given** — user intent takes precedence
- **No AI tag suggestions** — avoids sending full tag list on every AI request
- **`date` field** (not `startDate`) — display-only for day view, updated by drag-to-calendar
- **Drag handles on notes** — reorderable within day view, draggable to calendar dates
- **Tiptap + markdown storage** — rich editing, portable storage, full-text searchable
- **PostgreSQL full-text search + AI keywords** — AI generates search terms at save time, `tsvector`/`tsquery` at query time, no API calls needed for search
- **Tasks ↔ Notes linked only via shared tags** — no direct FK
- **Provider-agnostic AI** — interface in `types.ts`, xAI implementation first. `openai` npm package works with xAI's OpenAI-compatible API
- **Pagination on `/notes`** — 50 per page to prevent slow loads

### Outputs

- `src/db/schema.ts` — notes, noteTags, noteMetadata tables + relations
- `src/features/notes/` — types, consts, server, queries, mutations
- `src/features/ai/` — types, provider, xai, config
- `src/components/NoteItem.tsx`, `NoteDialog.tsx`
- `src/routes/_app/notes.tsx`
- Updated: `DayView.tsx`, `tag/$tagId.tsx`, `_app.tsx`, `AppLayoutContext.tsx`
- Tiptap integration (`@tiptap/react`, `@tiptap/starter-kit`, `@tiptap/pm`)

---

## Phase 8: Unified Items Architecture (Migration) ✅

> Migrate from separate `tasks`/`notes` tables to a single `items` table with a `type` column. This unifies the data layer — tasks, notes, and the new event type all become items. All existing pages, routes, and UI components remain separate. Data is migrated without loss.

### Why Now

The app has a small dataset, the schema is young, and we're about to add a third entity type (events/reminders). Adding another set of tables + junction table + server functions would triple the boilerplate. A unified model means:

- **One tag junction** (`itemTags`) instead of three (`taskTags`, `noteTags`, `reminderTags`)
- **Tag page is one query** — no UNION across three tables
- **Day view is one query** — filter by date, get tasks + notes + events together
- **Future types are free** — habits, bookmarks, etc. require zero new tables
- **Half the server functions** — one CRUD set with type filters

### 8A: New Schema

- [x] Create `items` table in `src/db/schema.ts`:
  - `id` (text PK — prefixed: `tsk_`, `nte_`, `evt_` by type)
  - `type` (text NOT NULL — `task` | `note` | `event`)
  - `title` (text NOT NULL)
  - `content` (text, nullable — task notes, note body, event description)
  - `date` (text, nullable — `startDate` for tasks, display date for notes, event date)
  - `dateCompleted` (text, nullable — tasks only)
  - `parentItemId` (text, nullable — self-ref FK for subtasks)
  - `sortOrder` (text NOT NULL, default `'a0'` — fractional indexing)
  - `userId` (text NOT NULL)
  - `dateCreated` (text NOT NULL)
  - `dateUpdated` (text NOT NULL)
- [x] Create `itemTags` junction table:
  - `itemId` (text FK → items.id CASCADE)
  - `tagId` (text FK → tags.id CASCADE)
  - Composite PK (itemId, tagId)
- [x] Create `itemMetadata` table (replaces `noteMetadata`):
  - `itemId` (text PK, FK → items.id CASCADE — one-to-one)
  - `keywords` (text, nullable — AI-generated)
  - `embedding` (bytea, nullable — future vector search)
- [x] Add relations: `itemsRelations` (self-ref subtasks, many itemTags, one itemMetadata, many schedules), `itemTagsRelations`, `itemMetadataRelations`. Update `tagsRelations` to reference `itemTags`.
- [x] Keep `tags` table unchanged — tags are already clean

### 8B: Data Migration

- [x] Write Drizzle migration that: — _`drizzle/0004_unified_items.sql`_
  1. Creates `items`, `itemTags`, `itemMetadata` tables
  2. Copies `tasks` → `items` with `type = 'task'`:
     - `id` → `id` (keep existing IDs)
     - `title` → `title`
     - `notes` → `content`
     - `startDate` → `date`
     - `dateCompleted` → `dateCompleted`
     - `parentTaskId` → `parentItemId`
     - `sortOrder` → `sortOrder` (already text)
     - `dateCreated` → `dateCreated`
     - Set `dateUpdated` = `dateCreated` (tasks didn't track this)
  3. Copies `notes` → `items` with `type = 'note'`:
     - `id` → `id`
     - `title` → `title` (nullable → use `'Untitled'` fallback)
     - `content` → `content`
     - `date` → `date`
     - `sortOrder` → `sortOrder` (convert integer to text: `CAST(sort_order AS TEXT)`)
     - `dateCreated` → `dateCreated`, `dateUpdated` → `dateUpdated`
  4. Copies `taskTags` → `itemTags` (taskId → itemId)
  5. Copies `noteTags` → `itemTags` (noteId → itemId)
  6. Copies `noteMetadata` → `itemMetadata` (noteId → itemId)
  7. Drops old tables: `tasks`, `notes`, `taskTags`, `noteTags`, `noteMetadata`
- ~~Create `src/db/migrate-data.ts` — standalone migration script (can be run independently, idempotent)~~ — _Dropped: the SQL migration copies the data_
- [x] Test migration locally: `pnpm db:generate && pnpm db:migrate` — verify zero data loss — _Now a test: "0004 unified items" in `src/db/migrations.test.ts`_
- [x] Update `src/db/seed.ts`:
  - Seed items of all three types (tasks, notes, events)
  - Seed itemTags for all types
  - Seed itemMetadata for notes

### 8C: Update Feature Modules

- [x] Create `src/features/items/` — shared base layer: — _Holds what tasks, notes and events share: types, columns, `insertItem`, `reorderItems`. The generic CRUD, queries and mutations below were dropped, because each feature queries `items` directly and nothing would call them_
  - `types.ts` — `Item` base type, `ItemType` enum (`task` | `note` | `event`), `Task`/`Note`/`Event` narrowed types (discriminated union on `type`)
  - `consts.ts` — query keys: `{ all: ['items'], byType: ['items', type], byId: ['items', id], byDate: ['items', 'date', date], byTag: ['items', 'tag', tagId] }`
  - `server.ts` — unified CRUD server functions:
    - `fetchItems(userId, { type?, date?, tagId?, completed?, parentId?, page?, limit? })` — flexible query with type/date/tag filters
    - `fetchItem(userId, itemId)` — single item with tags + metadata
    - `createItem({ type, title, content?, date?, tagIds?, parentItemId? })` — creates item + itemTags, auto-generates prefixed ID
    - `updateItem({ id, ...fields, tagIds? })` — tag sync in transaction
    - `deleteItem(itemId)` — hard delete (CASCADE handles tags + metadata)
    - `completeItem(itemId)` — toggle dateCompleted (tasks only)
    - `reorderItems(itemIds)` — batch reorder
  - `queries.ts` — React Query option factories wrapping server functions
  - `mutations.ts` — React Query mutations with optimistic updates
- [x] Update `src/features/tasks/` — thin adapter layer over items: — _Queries `items` directly rather than through `fetchItems`_
  - `server.ts` — task-specific server functions that call unified `fetchItems` with `type: 'task'`:
    - `fetchTasks`, `fetchTasksForDate`, `fetchBacklogTasks`, `fetchTasksByTag`, `fetchCompletedTasks`, etc.
    - These delegate to `fetchItems` with appropriate filters — keeps route loaders and queries unchanged
  - `types.ts` — `Task` type (narrowed from `Item` where `type === 'task'`)
  - `queries.ts` / `mutations.ts` — keep existing query keys + function signatures, rewire to unified layer
  - Existing routes and components continue importing from `features/tasks/` — no route changes needed
- [x] Update `src/features/notes/` — same thin adapter pattern: — _Queries `items` directly rather than through `fetchItems`_
  - `server.ts` — note-specific functions delegating to unified layer with `type: 'note'`
  - `types.ts` — `Note` type narrowed from `Item`
  - `queries.ts` / `mutations.ts` — rewire to unified layer
  - `searchNotes` — full-text search on items where `type = 'note'`, using content + title + metadata keywords
- [x] Create `src/features/events/` — new adapter for event items: — _Now only fetches events by tag; changes go through schedules_
  - `types.ts` — `Event` type narrowed from `Item` where `type === 'event'`
  - `server.ts` — event-specific functions: `fetchEvents`, `fetchEventsByTag`, etc.
  - `queries.ts` / `mutations.ts`

### 8D: Update Components

- [x] Update `src/components/TaskItem.tsx` — import `Task` from updated types (no visual changes)
- [x] Update `src/components/TaskDialog.tsx` — use updated create/update mutations
- [x] Update `src/components/NoteItem.tsx` — import `Note` from updated types
- [x] Update `src/components/NoteDialog.tsx` — use updated mutations
- [x] Update `src/components/SubtaskList.tsx` — uses items with `parentItemId`
- [x] Update `src/components/DayView.tsx` — single query for all items on date, render by type
- [x] Update `src/components/SortableTaskList.tsx` / `SortableList.tsx` — work with unified item types
- [x] Update `src/components/TagMultiSelect.tsx` — uses `itemTags` (no visible change)

### 8E: Update Routes

- [x] Update all route loaders to use new query options:
  - `/day/$date` — fetch items for date (all types)
  - `/backlog` — fetch items where type='task' and date is null
  - `/notes` — fetch items where type='note', paginated
  - `/tags` — unchanged (tags table didn't change)
  - `/tag/$tagId` — fetch items by tag (all types in one query)
- [x] All routes keep their current paths and visual layouts
- [x] Verify route loaders use `ensureQueryData` with new query option factories

### 8F: Testing & Verification

- [x] Update MSW handlers in `src/tests/mock/handlers.ts` for new data shapes — _The old task mock had no users and is gone; the handler now stands in for xAI, the only outside API_
- [x] Update existing unit tests — rewire to unified item types
- ~~Run data migration on real dev database — verify all tasks, notes, tags preserved~~ — _Closed: the migration drops the old tables, so there is nothing left to compare. The test above covers it_
- [x] **Verify**: `pnpm typecheck` passes — zero errors
- [x] **Verify**: `pnpm test` passes — all unit tests green
- [x] **Verify**: `pnpm test:e2e` passes — all existing E2E tests green (tasks, notes, tags, backlog, subtasks, navigation) — _There is no notes E2E spec_
- [x] **Verify**: `pnpm db:seed` works with new schema

### Decisions

- **Unified `items` table** — structural clarity traded for behavioral complexity (`if type === 'task'` branches), but reduces schema from 6 tables + 3 junctions to 3 tables + 1 junction
- **Thin adapter layers** — `features/tasks/` and `features/notes/` remain as facades. Routes and components don't know about the unified table — they import from the same feature modules as before
- **Keep prefixed IDs** — `tsk_`, `nte_`, `evt_` prefixes on `items.id` make type identifiable from ID alone (useful for debugging, URLs, logging)
- **`dateUpdated` added to tasks** — tasks previously lacked this; migration backfills with `dateCreated`
- **`sortOrder` standardized to text** — notes used integer, tasks used text (fractional indexing). Migration converts note sort orders to text
- **`title` is NOT NULL** — notes that had null titles get `'Untitled'` during migration. AI can still overwrite `'Untitled'`
- **Drop old tables in same migration** — data volume is small, migration is tested locally first, rollback is a re-seed

### Outputs

- `src/db/schema.ts` — `items`, `itemTags`, `itemMetadata` tables + relations (old tables removed)
- `src/features/items/` — types, consts, server, queries, mutations (new shared base layer)
- `src/features/tasks/` — updated to delegate to items layer
- `src/features/notes/` — updated to delegate to items layer
- `src/features/events/` — new adapter for event items
- Drizzle migration: data migration SQL + table drops
- Updated: components, routes, MSW handlers, seed data, tests

---

## Phase 9: Reminders & Notifications ✅

> Recurring and one-off reminders with system notifications, snooze, and task generation — built on the unified items architecture. **Split into six sub-phases (9A–9F), each independently shippable and testable.** Each sub-phase is a commit-sized chunk that leaves the app in a working state.

### Key Concepts

- **Event item** — an item with `type: 'event'`. Stands on its own in the reminders page. "Team standup" or "Take a break".
- **Schedule** — a timing attachment on any item. Defines when to fire (reminderTime), recurrence (RRULE), and behavior (notify only vs clone-as-task).
- **`cloneOnFire`** — when a schedule fires with `cloneOnFire: true`, it creates a new task item with the parent item's title/tags and `date = today`. "Water plants every 3 days" → event item + schedule with cloneOnFire → fresh completable task each time.
- **Any item can have a schedule** — set a reminder on a task ("remind me about this task tomorrow"), on a note ("review this note Friday"), or on an event (the default — standalone timed notification).

### Lessons Learned (from failed first attempt)

- **Don't create all feature code at once** — the events adapter, schedules feature, recurrence engine, UI components, route, and nav changes were attempted in a single pass. This created too many interdependencies and broke the app.
- **TanStack Start server functions** are the data layer — they call Drizzle directly. No HTTP layer, no REST endpoints. Each server function is `createServerFn()` with a Zod input validator and a `.handler()` that returns Drizzle query results.
- **Thin adapter pattern** — `features/tasks/` and `features/notes/` are facades over the unified `items` table. They each define their own `server.ts` with type-filtered queries, `types.ts` with narrowed types, and `queries.ts`/`mutations.ts` for React Query integration. `features/events/` should follow the exact same pattern.
- **Route loaders** use `ensureQueryData` with query option factories from `queries.ts`. Components use `useSuspenseQuery` with the same options.
- **DB tables already exist** — `schedules`, `scheduleHistory`, and `pushSubscriptions` were created in a prior migration. No schema changes needed.
- **Build vertically, not horizontally** — implement one complete slice (server → queries → mutations → component → route integration) before starting the next.

---

### Phase 9A: Events Feature Module (Data Layer Only) ✅

> **Since then:** the unused event server functions and mutations were removed. Reminders create events through the schedules feature.

> Create the thin events adapter over the unified items table. No UI, no routes — just the data layer following the exact same pattern as `features/tasks/` and `features/notes/`.

- [x] Create `src/features/events/types.ts`:
  - `Event` type (narrowed from `Item` where `type === 'event'`)
  - `EventWithSchedule` type — event with its attached schedule(s)
- [x] Create `src/features/events/consts.ts`:
  - Query keys: `eventsQueryKeys` (all, byId, byDate, byTag)
- [x] Create `src/features/events/server.ts`:
  - `fetchEvents(userId)` — all events, ordered by dateCreated DESC
  - `fetchEventsForDate(userId, date)` — events where `date` matches
  - `fetchEventsByTag(userId, tagId)` — events with a specific tag
  - `fetchEvent(userId, eventId)` — single event with tags
  - `createEvent({ title, content?, date?, tagIds? })` — creates item with `type: 'event'`, `evt_` prefixed ID
  - `updateEvent({ id, title?, content?, date?, tagIds? })` — tag sync in transaction
  - `deleteEvent(eventId)` — hard delete
- [x] Create `src/features/events/queries.ts` — React Query option factories wrapping server functions
- [x] Create `src/features/events/mutations.ts` — React Query mutations with optimistic updates (same pattern as tasks/notes)
- [x] Update `src/db/seed.ts` — add sample event items (2-3 events with tags)
- [x] **Verify**: `pnpm typecheck` passes
- [x] **Verify**: `pnpm test` passes (no regressions)
- [x] **Verify**: `pnpm db:seed` creates sample events

#### Outputs

- `src/features/events/` — types, consts, server, queries, mutations
- Updated: `src/db/seed.ts`

---

### Phase 9B: Schedules Feature Module (CRUD + RRULE) ✅

> Create the schedules data layer — server functions for schedule CRUD, plus the RRULE recurrence engine. No UI yet — this is purely the data + logic layer.

- [x] Install `rrule` npm package
- [x] Create `src/features/schedules/types.ts`:
  - `Schedule` type matching the `schedules` DB table
  - `ScheduleHistory` type matching `scheduleHistory` DB table
  - `ScheduleStatus` union: `'active' | 'snoozed' | 'dismissed' | 'completed'`
  - `RecurrencePattern` type — UI-friendly representation (freq, interval, byDay, etc.)
- [x] Create `src/features/schedules/consts.ts`:
  - Query keys: `schedulesQueryKeys` (all, byId, byItem, upcoming, recurring)
  - `SNOOZE_DURATIONS` — preset snooze options (5m, 15m, 1h, tomorrow 9am)
- [x] Create `src/features/schedules/recurrence.ts`:
  - `getNextOccurrence(rruleStr, after?)` — next fire time from RRULE
  - `getOccurrences(rruleStr, from, to)` — occurrences in a date range
  - `buildRRule(pattern: RecurrencePattern)` — construct RRULE string from UI-friendly pattern
  - `describeRRule(rruleStr)` — human-readable description ("Every Monday and Wednesday")
- [x] Create `src/features/schedules/server.ts` — CRUD server functions:
  - `fetchSchedules(userId)` — all active schedules with their item titles, ordered by reminderTime ASC
  - `fetchUpcomingSchedules(userId, limit?)` — active where reminderTime > now
  - `fetchSchedulesForItem(itemId)` — schedules attached to a specific item
  - `createSchedule({ itemId, reminderTime, rrule?, cloneOnFire? })` — attach schedule to item
  - `updateSchedule({ id, reminderTime?, rrule?, cloneOnFire? })` — update timing/behavior
  - `deleteSchedule(scheduleId)` — hard delete
  - `snoozeSchedule(scheduleId, duration)` — set snoozedUntil, status → `snoozed`
  - `dismissSchedule(scheduleId)` — one-off: status → `dismissed`. Recurring: advance to next occurrence
  - `fireSchedule(scheduleId)` — execute schedule action:
    - If `cloneOnFire` → create new task item with parent's title + tags, `date = today`. Log to `scheduleHistory` as `task_created`
    - If not `cloneOnFire` → log as `notified`
    - If recurring → calculate next occurrence, update `reminderTime`
    - If one-off → status → `completed`
  - `createEventWithSchedule(...)` — convenience: create event item + schedule in one transaction
- [x] Create `src/features/schedules/queries.ts` — React Query option factories
- [x] Create `src/features/schedules/mutations.ts` — React Query mutations with optimistic updates
- [x] Update `src/db/seed.ts` — add sample schedules: one-off event schedule, recurring event with cloneOnFire, reminder on an existing task
- [x] Unit tests: `src/features/schedules/recurrence.test.ts` — RRULE parsing, next occurrence calculation, human descriptions
- [x] **Verify**: `pnpm typecheck` passes
- [x] **Verify**: `pnpm test` passes

#### Outputs

- `src/features/schedules/` — types, consts, recurrence, server, queries, mutations
- `src/features/schedules/recurrence.test.ts`
- Updated: `src/db/seed.ts`
- Dependency: `rrule`

---

### Phase 9C: Reminders Page + Basic UI ✅

> Build the `/reminders` route and the core UI components. This is the first visible change — users can see, create, edit, and delete reminders. No push notifications yet — just CRUD and display.

- [x] Build `src/components/ReminderItem.tsx` — list item for reminders:
  - Bell icon (plain event) or checkbox-clock icon (cloneOnFire)
  - Title as primary text
  - Next occurrence datetime (relative: "in 2 hours", "tomorrow at 9am")
  - Recurrence badge if recurring (human-readable via `describeRRule`)
  - Tag badges (same styling as TaskItem)
  - Actions: Edit, Delete
  - Missed indicator for past-due (muted "Overdue" badge)
- [x] Build `src/components/RecurrencePicker.tsx` — embedded in ReminderDialog:
  - Preset buttons: None, Daily, Weekly, Monthly, Custom
  - Weekly → day-of-week checkboxes (Mon–Sun)
  - Monthly → day-of-month select
  - Custom → interval number + unit (days/weeks/months)
  - Human-readable preview below
- [x] Build `src/components/ReminderDialog.tsx` — create/edit reminder:
  - **Title** (text input, required)
  - **Description** (textarea, optional → stored as `content`)
  - **Generates task** toggle — sets `cloneOnFire`. Explanation: "Creates a new task each time this fires"
  - **Date & Time** picker (required — `reminderTime`)
  - **RecurrencePicker** component
  - **Tags** — `TagMultiSelect` (reused)
  - On save: calls `createEventWithSchedule` or updates existing
- [x] Create `/reminders` route (`src/routes/_app/reminders.tsx`):
  - Upcoming section: chronological list of events with active schedules, grouped by day (Today, Tomorrow, This Week, Later)
  - "+" button → ReminderDialog
  - Route loader: `ensureQueryData` for upcoming schedules
  - Page head: `title: "Reminders - whatIdid"`
- [x] Update `src/routes/_app.tsx`:
  - Add "Reminders" to `navItems`: `{ to: '/reminders', label: 'Reminders' }`
- [x] Update `src/components/AppLayoutContext.tsx`:
  - Add `reminderDialogOpen`, `editingEvent`, `handleOpenReminderDialog` to layout context
- [x] **Verify**: `pnpm typecheck` passes
- [x] **Verify**: `pnpm test` passes
- [x] **Verify**: `pnpm test:e2e` passes (existing tests — no new E2E yet)
- [x] **Verify**: Can create, view, edit, and delete reminders via the UI

#### Outputs

- `src/components/ReminderItem.tsx`, `ReminderDialog.tsx`, `RecurrencePicker.tsx`
- `src/routes/_app/reminders.tsx`
- Updated: `_app.tsx`, `AppLayoutContext.tsx`

---

### Phase 9D: Snooze, Dismiss & Schedule Actions ✅

> Add snooze/dismiss actions to reminders, the "Past" view, and integration with the tag page. This builds on the CRUD from 9C to add schedule lifecycle management.

- [x] Build `src/components/SnoozeMenu.tsx` — dropdown with preset options:
  - 5 min, 15 min, 1 hour, Tomorrow 9am
  - Calls `snoozeSchedule` mutation
- [x] Update `src/components/ReminderItem.tsx`:
  - Add Snooze dropdown (SnoozeMenu component)
  - Add Dismiss/Complete action (one-off → dismiss, recurring → advance)
  - Show snoozed state ("Snoozed until 3:30pm")
- [x] Update `/reminders` route — add Past section:
  - Paginated history from `scheduleHistory`, ordered by firedAt DESC
  - Shows action taken (notified, task_created, snoozed, dismissed)
  - Links to created tasks when action was `task_created`
- [x] Update `src/routes/_app/tag/$tagId.tsx`:
  - Events with schedules render using `ReminderItem`
  - Items with schedules (tasks/notes) show a small bell indicator
- [x] E2E test: `e2e/reminders.spec.ts`:
  - Create a one-off reminder, verify it appears in upcoming
  - Create a recurring reminder, verify recurrence description
  - Snooze a reminder, verify state change
  - Dismiss a reminder, verify it moves to past
  - Navigate to /reminders from nav
- [x] **Verify**: `pnpm typecheck`, `pnpm test`, `pnpm test:e2e` all pass

#### Outputs

- `src/components/SnoozeMenu.tsx`
- Updated: `ReminderItem.tsx`, `reminders.tsx`, `tag/$tagId.tsx`
- `e2e/reminders.spec.ts`

---

### Phase 9E: Schedule-on-Item Integration ✅

> Allow setting reminders on existing tasks and notes from their edit dialogs.

- [x] Add "Set Reminder" section to `TaskDialog.tsx`:
  - Collapsible section with datetime + optional recurrence
  - Creates a schedule attached to the task item (no new event created)
  - Shows existing schedules on the task if any
- [x] Add "Set Reminder" section to `NoteDialog.tsx`:
  - Same pattern — schedule attached to the note item
- [x] Add bell indicator on `TaskItem.tsx` for tasks that have schedules
- [x] Add bell indicator on `NoteItem.tsx` for notes that have schedules
- [x] **Verify**: `pnpm typecheck`, `pnpm test`, `pnpm test:e2e` all pass

#### Outputs

- New: `src/components/ItemSchedulesSection.tsx` — reusable list + add-form for schedules attached to an item
- Updated: `TaskDialog.tsx`, `NoteDialog.tsx`, `TaskItem.tsx`, `NoteItem.tsx`
- Updated: `DayView.tsx`, `routes/_app/backlog.tsx`, `routes/_app/notes.tsx` — wire `hasReminder` from `schedulesQueryOptions()`

---

### Phase 9F: Push Notifications & Server-Side Scheduler ✅

> The final piece — system-level push notifications and the server-side scheduler that fires due schedules. This is the most complex sub-phase but is isolated from all previous UI work.

- [x] Generate VAPID key pair, store in env vars
- [x] Install `web-push` npm package
- [x] Add env vars to `src/config/env.server.ts`: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`
- [x] Add `VAPID_PUBLIC_KEY` to `src/config/env.client.ts`
- [x] Server functions for push subscriptions:
  - `subscribePush({ endpoint, p256dh, auth })` — save to `pushSubscriptions`
  - `unsubscribePush(endpoint)` — remove subscription
- [x] Create `src/features/schedules/push.ts` — `sendPushNotification(userId, { title, body, url? })` using `web-push`
- [x] Create `src/features/schedules/scheduler.ts` — server-side schedule checker:
  - Runs on an interval (every 30s) checking for due schedules
  - Query: `WHERE (reminderTime <= now OR snoozedUntil <= now) AND status IN ('active', 'snoozed')`
  - For each due schedule: call `fireSchedule()`, then `sendPushNotification()`
  - Handles missed schedules (fires immediately on next check)
- [x] Integrate scheduler into app bootstrap (server-side only)
- [x] In-app foreground detection:
  - App focused → show sonner toast with snooze/dismiss actions
  - App in background → Web Push notification
- [x] Create `public/sw.js` — hand-rolled service worker (replaced earlier `notification-sw.js` plan):
  - `push` event → forward to visible clients via postMessage, otherwise `showNotification()`
  - `notificationclick` → focus existing window or `clients.openWindow()`
  - Doubles as the update-prompt SW (handles `SKIP_WAITING`)
- [x] Create `src/features/schedules/sw-registration.ts`:
  - Subscribe to push with VAPID public key
  - Send subscription to server (`subscribePush`)
  - Handle permission denied gracefully + auto-resubscribe when permission already granted
- [x] Push permission prompt — inline banner on `/reminders` if notifications not granted
- [x] **Verify**: `pnpm typecheck`, `pnpm test`, `pnpm test:e2e` all pass
- [x] **Verify**: Push subscription flow works in Safari (PWA) and Chromium

#### Outputs

- `src/features/schedules/push.ts`, `scheduler.ts`, `sw-registration.ts`, `start-scheduler.ts`
- `public/sw.js` (hand-rolled, replaces earlier `notification-sw.js` plan)
- Updated: `env.server.ts`, `env.client.ts`, `reminders.tsx`, `_app.tsx` (foreground listener)
- Dependency: `web-push`

---

### Phase 9G: Production Hardening ✅

> Lessons learned from the first prod deploy. Push works end-to-end on Safari PWA + Chromium. Several silent-failure traps were patched so the next environment doesn't repeat them.

- [x] Eager scheduler boot via `boot.mjs` wrapper — Nitro lazy-loads SSR modules, so the scheduler wouldn't start until the first HTTP request. Wrapper warmups `/reminders` to force-boot within ~1.5s of container start
- [x] Periodic `[scheduler] Health: N ticks completed` log so operators can confirm the loop is alive
- [x] CI guard in `.github/workflows/deploy.yml` — fails the build loudly if `vars.VAPID_PUBLIC_KEY` is empty (silent empty-string substitution previously shipped a broken client bundle)
- [x] Added dev `.env`, `.env.local`, `.env.*.local` to `.dockerignore` — prevented dev VAPID/AI/DB credentials from being baked into prod images

#### Open follow-ups

- [x] **Auto-run migrations on deploy** — `boot.mjs` now applies pending Drizzle migrations against `DATABASE_URL` before starting the Nitro server. Idempotent via `__drizzle_migrations`. Closes the silent-failure gap where missing migrations (e.g. `0007` unique index on `push_subscriptions.endpoint`) broke push subscribe in prod.
- [x] Document Brave-on-desktop quirk and Safari Add-to-Home-Screen / Add-to-Dock requirement — added to `README.md` under "Browser support for push notifications".

#### Outputs

- `boot.mjs`, updated `Dockerfile`, updated `.github/workflows/deploy.yml`, updated `.dockerignore`, updated `src/features/schedules/scheduler.ts`

---

### Decisions (Phase 9, all sub-phases)

- **Events are items** — `type: 'event'` in the unified items table. No separate entity. Tags, dates, and all item features come free
- **Schedules are orthogonal** — any item can have schedules. Event + schedule = standalone reminder. Task + schedule = "remind me about this task". Item + schedule + cloneOnFire = recurring task generation
- **`cloneOnFire` replaces "reminder type"** — instead of `event` vs `task` reminder types, it's a boolean on the schedule. Simpler, more flexible
- **RRULE standard** — iCal-compatible recurrence rules via `rrule` package. Future-proof, powerful, widely understood
- **`scheduleHistory` for audit trail** — every fire/snooze/dismiss logged. Enables "past" view without losing data as recurring schedules advance
- **Server-side scheduler + SW fallback** — server polls every 30s for reliability, SW handles background push delivery
- **Separate service worker** — `notification-sw.js` is distinct from MSW's `mockServiceWorker.js`
- **VAPID keys in env vars** — standard Web Push auth, generated once per deployment
- **Snooze presets only** — 5m, 15m, 1h, tomorrow 9am. No custom time picker
- **Reminder Dialog creates event + schedule** — one dialog, one operation. For adding a reminder to an existing task/note, the TaskDialog/NoteDialog inline a schedule picker
- **DB tables already exist** — `schedules`, `scheduleHistory`, `pushSubscriptions` were created in a prior migration. No schema changes needed for 9A–9F
- **Build vertical slices** — each sub-phase delivers a complete layer (data → UI → integration) that works independently. Push notifications (9F) are entirely optional — the app is fully functional after 9D

---

## Phase 10: Keyboard Navigation & Shortcuts (not started)

> **Current state:** only `Cmd/Ctrl+N` (note) and `Cmd/Ctrl+T` (task) exist, in `src/routes/_app.tsx`. Browsers usually reserve both.

> Make the entire app drivable from the keyboard. Global shortcuts for the most common creation flows, plus first-class focus management across lists, dialogs, and navigation.

### Goals

- Zero-mouse creation for tasks, notes, and reminders
- Predictable focus order through the app shell (sidebar → main content → item lists)
- Discoverable shortcuts via a help overlay (`?`)
- No regressions to screen-reader behavior — shortcuts layer on top of existing Radix/ARIA semantics, they don't replace them

### Sub-phases

#### 10A: Shortcut Infrastructure

- [ ] Add `src/hooks/useHotkey.ts` — thin wrapper around keydown listeners with:
  - Modifier normalization (`Cmd` on macOS, `Ctrl` elsewhere via `navigator.platform`)
  - Automatic ignore when focus is in an editable target (`input`, `textarea`, `[contenteditable]`) unless the shortcut opts in
  - Scope support (global vs dialog-local) so dialog shortcuts don't fire on the shell
- [ ] Add `src/features/shortcuts/registry.ts` — single source of truth for `{ id, keys, description, scope, handler }` bindings
- [ ] Add `ShortcutsProvider` in `_app.tsx` that wires the registry to a single global `keydown` listener
- [ ] Unit tests: modifier detection, editable-target skip, scope isolation

#### 10B: Global Creation Shortcuts

- [ ] `C` then `T` (or `Cmd/Ctrl+Shift+T`) → open TaskDialog for current day
- [ ] `C` then `N` (or `Cmd/Ctrl+Shift+N`) → open NoteDialog
- [ ] `C` then `R` → open ReminderDialog
- [ ] `C` then `E` → open event-with-reminder variant
- [ ] All creation dialogs autofocus the title field and submit on `Enter` / close on `Esc` (audit existing dialogs for consistency)
- [ ] Show the active leader-key hint in the bottom-right when `C` is pressed (timeout: 1.5s)

#### 10C: Navigation Shortcuts

- [ ] `G` then `D` → Day view (today)
- [ ] `G` then `B` → Backlog
- [ ] `G` then `N` → Notes
- [ ] `G` then `R` → Reminders
- [ ] `[` / `]` → previous / next day on day view
- [ ] `T` → jump to today on day view
- [ ] `/` → focus global search (once search exists; otherwise skip)
- [ ] Update sidebar link aria-labels to include the shortcut hint (e.g. "Backlog (g b)")

#### 10D: List & Item Keyboard Flow

- [ ] `J` / `K` (or `↓` / `↑`) → move focus between items in the active list (day view, backlog, notes, reminders)
- [ ] `Space` → toggle completion on the focused task/subtask
- [ ] `Enter` → open edit dialog for the focused item
- [ ] `E` → focus the inline title input of the focused item
- [ ] `Delete` / `Backspace` → delete focused item (with confirm for items that have subtasks/content)
- [ ] `Shift+↑` / `Shift+↓` → reorder focused item (wires into existing dnd-kit ordering)
- [ ] Ensure every item row has `tabIndex={0}` and a visible focus ring using existing tokens (no new colors)

#### 10E: Dialog & Form Keyboard Flow

- [ ] Audit all dialogs (`TaskDialog`, `NoteDialog`, `ReminderDialog`, `NoteItem` inline editor) for:
  - `Esc` closes without saving
  - `Cmd/Ctrl+Enter` submits
  - Trap focus within the dialog (Radix already does this — verify it holds after our changes)
  - Tab order matches visual order
- [ ] Subtask list in `TaskDialog`: `Enter` on last subtask creates a new one; `Backspace` on an empty subtask removes it and refocuses the previous row
- [ ] Date/time pickers (`DateTimePicker`, `RecurrencePicker`) navigable entirely via arrow keys + `Enter`

#### 10F: Help Overlay & Discoverability

- [ ] `?` (shift+/) → open a modal listing every registered shortcut grouped by scope
- [ ] Overlay reads from the registry so new shortcuts are documented automatically
- [ ] `Esc` closes the overlay
- [ ] Add a "Keyboard shortcuts" link at the bottom of the sidebar

### Decisions (Phase 10)

- **Leader-key sequences (`c`, `g`) over deep modifier chords** — keeps shortcuts memorable and avoids clashing with browser/OS bindings. Single-letter chords still available for the hottest paths (`J/K`, `Space`, `Enter`, `Esc`)
- **`Cmd/Ctrl+Shift+<letter>` for creation fallbacks** — covers users who dislike leader keys. Avoids plain `Cmd/Ctrl+N` because browsers reserve it for new window
- **Registry-driven, not scattered listeners** — one source of truth makes the help overlay, docs, and tests trivial. Prevents shortcut drift between features
- **Respect editable targets by default** — no shortcut fires while typing unless it explicitly opts in (`Cmd/Ctrl+Enter` submit is the main exception)
- **Platform-aware modifiers** — `useHotkey` translates `Mod` to `Cmd` on macOS and `Ctrl` elsewhere; shortcut descriptions in the help overlay render the right glyph per-platform
- **Don't re-invent Radix** — dialog focus trapping, menu arrow-key navigation, and roving tabindex on existing primitives stay. New code only handles app-level navigation and list focus

---

## Phase 11: Mobile UX Overhaul (built, manual checks open)

> Fix the broken mobile experience: swipeable calendar drawer, bottom tab navigation, always-visible action icons, proper tap targets, and responsive spacing. The app currently hides core navigation affordances on touch devices and wastes screen space with desktop-only padding.

### Implementation Order

11D (bottom nav + layout shell) → 11A (spacing/targets) → 11B (icon visibility) → 11C (calendar drawer) → 11E (polish + E2E)

---

### 11D: Bottom Tab Navigation & Mobile Layout Shell

> Establish the mobile layout chrome first — everything else builds on this foundation.

- [x] Create `src/components/BottomNav.tsx` — fixed bottom bar, hidden on `lg:+` breakpoint
  - Five tabs with icon + short label (`text-[10px]`): Today (calendar-check), Backlog (inbox), Notes (file-text), Reminders (bell), Tags (tag)
  - Active tab highlighted with `text-primary` and subtle indicator
  - Tab taps navigate to corresponding routes (`/day/{today}`, `/backlog`, `/notes`, `/reminders`, `/tags`)
  - `env(safe-area-inset-bottom)` padding for notched iPhones
- [x] Restructure mobile top bar (below `lg:` breakpoint):
  - Page title centered (day view shows formatted date, other pages show route name)
  - Calendar trigger icon (right side) — opens calendar drawer (wired in 11C, button added now as placeholder)
  - "+" create button (right side, before calendar icon) — creates page's primary item type directly (day=task, backlog=task, notes=note, reminders=reminder, tags=tag)
  - Back button (conditional, for tag drill-in)
  - Hide existing horizontal nav links on mobile (keep for `lg:+`)
- [x] Hide FAB on mobile (`hidden lg:fixed` or similar) — creation handled by per-page "+" button
- [x] Adjust main content bottom padding to account for bottom nav height (~64px + safe area)
- [x] **Verify**: `pnpm typecheck`, `pnpm test`, `pnpm test:e2e` all pass
- [ ] **Verify**: Manual test at 375px — tabs navigate, active state visible, no overlap — _Manual check still open_

#### Outputs

- New: `src/components/BottomNav.tsx`
- Updated: `src/routes/_app.tsx` (top bar restructure, FAB hidden on mobile, bottom padding)

---

### 11A: Responsive Spacing & Tap Target Fixes

> Fix wasted space and undersized touch targets across the app.

- [x] Remove desktop-only `pl-8` padding from DayView and other content pages — replace with `pl-0 lg:pl-8` or remove entirely (the `max-w-2xl px-4` container handles centering)
- [x] Increase icon button tap areas on TaskItem, NoteItem, ReminderItem from `size-4` to minimum 44×44px (keep icon visually small at `size-4`, increase clickable padding wrapper to `p-2.5`) — _The `icon-row` button size; measured in `e2e/mobile.spec.ts`_
- [x] Increase checkbox tap targets in SubtaskList
- [x] Increase expand/collapse chevron tap targets
- [x] Hide keyboard shortcut tooltips on touch devices (Tailwind v4 `hover:` compiles to `@media (hover: hover)`) — _The only shortcut tooltip is on the desktop-only note button_
- [x] **Verify**: `pnpm typecheck`, `pnpm test`, `pnpm test:e2e` all pass
- [ ] **Verify**: Manual test at 375px — no horizontal overflow, tap targets comfortable — _Overflow and sizes are tested; how it feels on a phone is still open_

#### Outputs

- Updated: `src/components/DayView.tsx`, `src/components/TaskItem.tsx`, `src/components/NoteItem.tsx`, `src/components/ReminderItem.tsx`, `src/components/SubtaskList.tsx`

---

### 11B: Always-Visible Action Icons on Mobile

> Make edit/delete/drag actions discoverable on touch devices.

- [x] Gate `opacity-0 group-hover:opacity-100` pattern behind `@media (hover: hover)` — on touch devices, action icons are always visible in `text-muted-foreground` — _The `.hover-show` class in `app.css`_
- [x] Drag handles: always visible on mobile (muted), hide-until-hover on desktop only
- [x] Add `activationConstraint: { delay: 200, tolerance: 5 }` to dnd-kit `PointerSensor` for touch — requires 200ms long-press on drag handle to initiate drag (prevents accidental drags while scrolling)
- [x] Apply same visibility pattern to TaskItem, NoteItem, and SortableList/SortableTaskList drag handles
- [x] **Verify**: `pnpm typecheck`, `pnpm test` pass
- [ ] **Verify**: Manual test — icons visible without hovering on touch; hidden until hover on desktop; drag requires long-press — _Manual check still open_

#### Outputs

- Updated: `src/components/TaskItem.tsx`, `src/components/NoteItem.tsx`, `src/components/SortableList.tsx` or `src/components/SortableTaskList.tsx`

---

### 11C: Mobile Calendar Drawer

> Provide date navigation on mobile via a drawer from the right edge.

- [x] Wire the calendar trigger button added in 11D to open a right-side vaul drawer containing `MiniCalendar`
- [x] Drawer only rendered below `lg:` (desktop keeps sidebar calendar)
- [x] When user taps a day in the drawer calendar → navigate to `/day/$date` and auto-close the drawer
- [x] Drawer dismissible by swiping right or tapping overlay (vaul built-in) — _Also has a close button, because the panel covers the overlay on phones_
- [x] Pass `hideTodayButton` prop to MiniCalendar inside drawer (redundant with bottom nav "Today" tab)
- [x] **Verify**: `pnpm typecheck`, `pnpm test`, `pnpm test:e2e` pass
- [ ] **Verify**: Manual test at 375px — calendar button opens drawer, day selection navigates and closes — _Tested at 390px; check on a phone still open_

#### Decisions

- Open via trigger button only (not edge-swipe) — vaul doesn't support swipe-to-open natively
- No drag-to-calendar on mobile — date changes via TaskDialog edit flow. Drag-to-calendar remains a desktop power-user feature

#### Outputs

- Updated: `src/routes/_app.tsx` (drawer wrapper + trigger wiring)
- Updated: `src/components/MiniCalendar.tsx` (optional `hideTodayButton` prop)

---

### 11E: Touch Polish & Mobile E2E Tests

> Final polish for the installed PWA experience + automated regression coverage.

- [ ] Ensure calendar drawer doesn't conflict with iOS back-swipe gesture (drawer from right, iOS back from left — verify) — _Manual check still open_
- [x] Fix overflow/scroll in drawer when MiniCalendar is taller than viewport
- [x] Optional: `navigator.vibrate(10)` haptic feedback on task completion toggle (feature-detect, no-op if unavailable) — _iOS browsers do not support it_
- [ ] Test overscroll behavior — ensure pull-to-refresh doesn't interfere with vaul drawer gestures — _Manual check still open_
- [x] Add `mobile` project to `playwright.config.ts` (iPhone 14 viewport: 390×844)
- [x] Write mobile E2E tests (`e2e/mobile.spec.ts`):
  - Bottom nav navigation (tap each tab, verify route change)
  - Calendar drawer open/close/select-date
  - No horizontal overflow check (assert `document.body.scrollWidth <= viewport.width`)
- [x] **Verify**: `pnpm typecheck`, `pnpm test`, `pnpm test:e2e` all pass (including new mobile tests)
- [ ] **Verify**: Installed PWA on iOS — safe areas respected, no gesture conflicts — _Manual check still open_

#### Outputs

- Updated: `playwright.config.ts` (mobile project)
- New: `e2e/mobile.spec.ts`
- Updated: `src/components/MiniCalendar.tsx`, `src/routes/_app.tsx` (polish fixes)

---

### Decisions (Phase 11)

- **Calendar as right drawer with trigger button** — vaul doesn't support swipe-to-open, only swipe-to-dismiss. Trigger button is reliable; edge-swipe deferred
- **No drag-to-calendar on mobile** — date reassignment via TaskDialog edit. Desktop drag-to-calendar unchanged
- **Always-visible icons over swipe-to-reveal** — simpler, more discoverable, consistent with existing UI
- **Long-press (200ms) to activate drag** — prevents scroll/drag conflict on touch devices
- **5-tab bottom nav with icon + label** — Today, Backlog, Notes, Reminders, Tags. Covers all primary routes
- **No FAB on mobile** — per-page "+" button in top bar handles creation. FAB remains on desktop
- **"+" creates page's primary type directly** — no type picker menu. Day=task, Notes=note, Reminders=reminder, etc.
- **Day view note creation via Notes page** — create note there, set date in dialog. Keeps day view "+" simple (task-only)
- **`lg:` (1024px) as single breakpoint** — tablets in portrait get mobile layout. Consistent with existing sidebar breakpoint
- **Page title centered in mobile top bar** — gives context (formatted date on day view, route name elsewhere)
- **Completed tasks stay visible inline** — day view lists are short enough; no collapse toggle needed
- **Mobile Playwright project** — 2-3 focused E2E tests at 390×844 viewport for regression coverage
- **Independent of Phase 10** (Keyboard Shortcuts) — no dependencies, can implement in either order

---

## Phase 12: Multi-User & Auth (Future)

> **Note:** the single user is signed in by Cloudflare Access, and the server checks its token. Multi-user support is not built.

> Add authentication so it can be shared or self-hosted for multiple users.

- [ ] Evaluate auth libraries (better-auth, Lucia, or similar)
- [ ] Implement auth — login, register, session management
- [ ] Scope all server function queries by authenticated userId
- [ ] Login/register routes
- [ ] Protected route middleware
- [ ] User settings/preferences

**This phase is deliberately deferred — not part of initial implementation.**

---

## Phase 13: Loose Features (open list)

> Small features that do not belong to a larger phase. Add new ideas at the bottom of the list at any time. The phase never closes: tick each feature when it is done.

### 13A: Pinned Tags ✅

- [x] Pin and unpin a tag from its page — `tags.date_pinned`, migration `0012_pinned_tags`
- [x] Show pinned tags in the desktop navigation, in the order they were pinned — `src/components/PinnedTags.tsx`
- [x] Scroll the pinned tags sideways when they do not fit; the main links stay in view
- [x] Mark pinned tags on the Tags page

### 13B: Delete Any Tag ✅

- [x] Offer "Delete tag" on every tag page, not only on empty tags, with a confirmation
- [x] Keep the tasks, notes and reminders, and remove only the tag from them

### 13C: Hide Completed Tasks in the Backlog ✅

- [x] Hide completed tasks on the Backlog page by default — `src/routes/_app/backlog.tsx`
- [x] Show and hide them with a "Show completed (n)" button below the open tasks

### 13D: Archive Tags ✅

- [x] Archive and unarchive a tag from its page — `tags.date_archived`, migration `0013_archived_tags`
- [x] Hide archived tags on the Tags page by default, behind a "Show archived (n)" button — `src/components/ShowHiddenButton.tsx`, shared with the Backlog
- [x] Leave archived tags out of the navigation, and out of the tag pickers until they are searched for

### 13E: Hide Completed Tasks on Tag Pages ✅

- [x] Hide completed tasks on every tag page by default, behind the same "Show completed (n)" button — `src/routes/_app/tag/$tagId.tsx`

### 13F: Order Tasks on a Tag Page ✅

- [x] Drag open tasks into any order on a tag page — `item_tags.sort_order`, migration `0014_tag_task_order`, `reorderTasksInTag`
- [x] Keep a task's place when its other tags are edited, and put tasks that are new to the tag at the end

### Decisions (Phase 13)

- **Each tag has its own order** — a tag mixes days and the Backlog, and `items.sort_order` changes when a task moves or rolls over to today. Ordering a tag does not change any other list
- **Archiving only hides a tag** — items keep it, its page still works, and unarchiving brings back its pin
- **Creating a tag with the name of an archived tag unarchives it** — names are unique, so there is no second tag to create
- **"Show archived" is not saved** — like "Show completed", it is off on every visit
- **The day view always shows completed tasks** — it is the record of what was done that day. The Backlog and the tag pages hide them
- **"Show completed" is not saved** — completed tasks are hidden again on every visit
- **Pins are desktop only** — the phone tab bar has no room, but a tag can be pinned from a phone
- **Pinning and archiving do not count as edits** — the tag keeps its place in the Tags list

---

## Phase 14: Agent Access (MCP) (planned)

> Let AI agents read and write the app's data where it is hosted, through an MCP server at `/mcp` inside the app. Agents can do what the owner can do in the UI, and the owner can undo it. No agent is built here: any MCP client connects to it, first Claude Code, then claude.ai, then unattended agents (ones that run by themselves, such as on a schedule, with nobody there to approve each step).

**Non-goals:** live updates in an open tab (the app already refreshes on focus), MCP resources and prompts, an agent that runs inside the app, a version history of the owner's own edits, multi-user support (Phase 12).

**Left out of the tools on purpose:**

- `subscribePush` and `unsubscribePush` — they belong to a browser, not to the data. An agent could send the reminder texts to another device, or silence the owner's
- `processNoteWithAI` — it sends note text to xAI, and agents can write titles themselves
- `fillScheduleTimeZones` — clean-up that the browser does
- The journal, undo and limits below — an agent must not control its own safety net

### How it works

- **SDK** — `@modelcontextprotocol/server` (v2 of the official TypeScript SDK, at least 2.3.0, which fixes a memory exhaustion and a leak between clients; it needs zod 4, which the app has). `createMcpHandler(factory).fetch(request)` takes a web `Request`, so it fits `src/server.ts` without an adapter. The factory makes a new server for every request. It keeps no sessions, and serves the 2026-07-28 protocol and older clients. v1 (`@modelcontextprotocol/sdk`) brings in Express and Hono and is not needed
- **Routing** — in `respond()` in `src/server.ts`, after `isRefusedCrossOrigin`: if MCP is on and `pathname === "/mcp"` exactly, check the token against the MCP audience and the list of allowed clients, and answer from the MCP handler. This branch never reaches `handler.fetch`. Every other path, including `/mcp/`, `/mcp/x` and `/%6Dcp`, needs the main audience as today
- **Off by default** — MCP is on only when `CF_ACCESS_MCP_AUD` is set, or in the dev server (`import.meta.env.DEV`, and not a built server, since a build with `NODE_ENV=development` sets it too) while Access is off. A production server without Access never serves it. The handler is loaded with `await import()` only when MCP is on, so a fault in it cannot stop the app from starting
- **Read-only by default** — without `MCP_ALLOW_WRITES=true` the write tools are not registered
- **Time zone** — agents send no `tz` cookie, so "today" and "09:00" use the server's zone, `Intl.DateTimeFormat().resolvedOptions().timeZone`. The Docker image sets none, so that is **UTC** until the owner sets `TZ` (such as `TZ=Europe/London`) on the container. An unknown name gives `undefined`: use UTC and log a warning. The log shows the zone when MCP loads
- **`TZ` does not change the rest of the app** — stored times are UTC, reminders repeat in the zone stored on each, and without a cookie the server uses `"UTC"` by name. All 385 unit tests pass with `TZ` set to UTC, New York and Auckland. Only dates in server-rendered HTML follow it, until the browser takes over
- **Shared logic** — plain functions go in `src/features/*/operations.ts`, next to `server.ts`. They take the database transaction and the time zone as arguments, and never import `db`. They cannot be exports of `server.ts`: components import that file, and only the server function handlers are removed from the browser bundle, so `~/db` would come with them

### Tools

Reads return `today`, `timeZone` and ids. Lists return at most 50 entries, with the first 300 characters of the content. Writes return the changed item and the id of the call, for the activity page.

| Tool               | Input                                                                                                             | Notes                                                                                                  |
| ------------------ | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `list_tasks`       | `view` (`day`, `backlog`, `tag`), `date?` (default today), `tagId?`, `includeCompleted?` (default false), `page?` | Today includes overdue tasks, as in the app                                                            |
| `list_notes`       | `date?`, `tagId?`, `page?`                                                                                        | Newest edit first                                                                                      |
| `list_reminders`   | `page?`                                                                                                           | Active and snoozed, next first                                                                         |
| `list_tags`        | `includeArchived?`, `page?`                                                                                       |                                                                                                        |
| `search_items`     | `query`, `type?` (`task`, `note`, `event`), `page?`                                                               | Title, content and note keywords                                                                       |
| `get_item`         | `id`, `offset?`, `partToken?`                                                                                                   | Any type, with tags, subtasks, reminders and `dateUpdated`. Up to 50,000 characters, then `nextOffset` |
| `create_task`      | `title`, `content?`, `date?` (none means Backlog), `tagIds?`, `parentTaskId?`                                     | The parent must be a top-level task                                                                    |
| `create_note`      | `content`, `title?`, `date?`, `tagIds?`                                                                           |                                                                                                        |
| `update_item`      | `id`, `title?`, `content?`, `contentVersion?`, `appendContent?`, `date?`, `completed?`, `tagIds?`                    | Null clears `content` (not for notes) or `date`. `tagIds` replaces the list                            |
| `delete_item`      | `id`                                                                                                              | A task with its subtasks, or a note, as in the UI                                                      |
| `reorder_items`    | `view` (`day`, `backlog`, `tag`, `notes`), `date?`, `tagId?`, `ids`                                               | Needs every open id of that list, since all its keys are written again                                 |
| `create_reminder`  | `itemId?` or `title?`, `content?`, `tagIds?`; `remindAt`, `repeat?`, `createTask?`                                | On an existing item, or stand-alone                                                                    |
| `update_reminder`  | `id`, `remindAt?`, `repeat?` (null means once), `createTask?`                                                     | Keeps the zone stored on the reminder                                                                  |
| `snooze_reminder`  | `id`, `duration` (`5m`, `15m`, `1h`, `tomorrow9am`)                                                               |                                                                                                        |
| `dismiss_reminder` | `id`                                                                                                              | A repeating one moves to its next time                                                                 |
| `delete_reminder`  | `id`                                                                                                              |                                                                                                        |
| `create_tag`       | `name`, `description?`, `color?`                                                                                  | The name of an archived tag restores it, as in the UI                                                  |
| `update_tag`       | `id`, `name?`, `description?`, `color?`, `pinned?`, `archived?`                                                   |                                                                                                        |
| `delete_tag`       | `id`                                                                                                              | Items stay                                                                                             |

- The app's own limits apply (notes 500,000 characters, other text 1,000). `tagIds` holds at most 20 ids, and unknown ids get a clear error
- `content` needs `contentVersion`, a hash of the stored content, and is refused if that has changed. Only the last part of `get_item` and a write that sent all of the content give it, and each later part needs the token of the one before. This stops an agent from replacing text that has changed since it read it. Appends, deletes and other fields have no such check, only undo
- `completed: true` on a completed task keeps its first time. A new `date` for a completed task follows the rule in `useMoveTaskToDate` (noon on that day, or open again if it is in the future). Subtasks get no `date`
- `remindAt` is a time in the server's zone such as `2027-03-01T09:00`, or one with an offset. It must be in the future, as the scheduler fires a past one at once. `repeat` is an RRULE checked by `rruleString`
- Input schemas are strict, flat objects, with cross-field rules checked in the tool, because some clients refuse a top-level `anyOf`

### Safety net

**1. A journal written by the database.** Triggers on `items`, `item_tags`, `item_metadata`, `tags`, `schedules` and `schedule_history` copy each changed row, but only while `NULLIF(current_setting('app.agent_call', true), '')` is not null: on a used connection the setting is `''`, not null. Deletes that cascade are caught too, and a tool cannot forget to record something. If the journal cannot be written, the change fails as well.

- `agent_calls`: id, tool, actor (the service token's client ID, `user` or `owner`), date, size, and for an undo the calls that it undid (`fetchUndoneBy()` turns that around, so that undoing an undo needs no extra bookkeeping). `agent_changes`: order, call id, table, operation, row key, old and new values as `jsonb` (for an update, only the columns that changed)
- All write tools go through one wrapper, `agentWrite()`. In one transaction it takes an advisory lock (one agent write at a time), inserts the call, runs `set_config('app.agent_call', id, true)`, and passes that transaction to the tool. The setting ends with the transaction, so the owner's own writes on the same connection are never recorded (test this on one connection, before and after an agent write)
- `notification_deliveries` is left out: it is a sending log, and restoring it could send old notifications

**2. An "Agent activity" page, for the owner only.** It lists calls with their changes, and offers "Undo" for one call and "Undo everything since here". Both use ordinary server functions, which need the main audience, so no agent token reaches them.

- **Net effect** — undo works out each row's state before the first and after the last selected change, then applies the difference in one transaction: all of it or none
- **Order** — cascades are recorded parent first and can cross tables, so replaying them backwards breaks foreign keys. The migration makes the foreign keys `DEFERRABLE INITIALLY IMMEDIATE`, and only undo defers them. A prototype on PGlite with a parent, subtask, tag, reminder and history restored identical rows, also after undoing the undo
- **Conflicts** — undo stops and lists the rows if a changed column no longer has the value the agent left, or if a row to be removed has gained a tag, subtask or reminder. `date_updated` and `sort_order` do not count, as they change by themselves, and a newer `sort_order` is kept unless the date goes back too. The owner can then choose "Undo anyway". Two more conflicts: something else changed the row between two of the selected calls, and a tag of a restored item has been deleted ("Undo anyway" restores the item without it). A tag link whose item is gone is a conflict too, and stays gone
- **Undo can be undone** — it is itself a recorded call with the actor `owner`, so "Undo anyway" loses nothing either
- **What cannot be restored** — if a tag's name was used again, or what a row other than a tag link belongs to is gone, undo says so and changes nothing, also with "Undo anyway"
- **Sort keys** — they come back as they were. They are not unique, and lists break ties by id
- **Roll-forward** — an overdue task that moved to today after an agent changed its date is not a conflict: it is open, its date is later, and `date_updated` is what the agent left. After an undo it rolls forward again on the next visit
- **Reminders do not fire late** — a restored reminder whose time has passed moves to its next time if it repeats, and is dismissed if it does not. The result lists these. Tasks that a reminder has already created stay, and are listed too (from `schedule_history`)

**3. Limits that survive a restart**, counted from the two tables inside the same lock: 60 calls a minute, 1,000 a day, 50 deleted items, tags and reminders an hour (cascades included), and 500 MB of journal (the owner can free space with a confirmed "Delete history older than…" action on the activity page, which agents cannot reach). Above a limit the call is rolled back with a clear error, and the owner gets one push notification an hour at most, without any content. Undo does not count. Two more limits:

- All calls, reads too: 120 a minute, in memory. The activity page shows each client's last read and its number of reads since the start, since a journal of changes does not show reading
- No agent write may make a reminder active and repeating, by creating or updating it, while 50 already are, since each can create a task a day. Snoozed ones count, as they become active again

**4. Backups as the last resort.** The journal is in the same database, so it does not help if that is lost. `scripts/db-backup.sh` exists, and has to run every day.

- Calls older than 30 days are removed when the app starts and at each agent write. Until then, the journal also keeps text that an agent deleted

### Steps

Each step is safe to deploy on its own, as long as the owner does the roll-out part of 14.1 before merging it. Merging to `main` deploys, so nothing is reachable until the owner sets the variables, and no write tool exists before the journal is in place.

**14.1: Close today's app (worth doing even without agents)**

- [x] `src/config/env.schema.mjs`: in production, refuse to start without `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD` and the new `CF_ACCESS_EMAIL`, unless `ALLOW_UNAUTHENTICATED=true`. That flag only permits all `CF_ACCESS_*` variables to be unset, and warns at each start: if any is set, all are required and enforced. In the README, pair it with `HOST=127.0.0.1` for a local `pnpm start`. Today a missing variable opens the whole app with only a warning. `src/config/access.ts` applies the same rule to any built server (`__BUILT__`, set by the `vite build` command), so that a wrong `NODE_ENV` cannot skip it
- [x] `src/config/access.ts`: require the token's `email` to equal `CF_ACCESS_EMAIL`, ignoring case. A mistake in the Access policy then lets nobody else in. Service tokens have no `email`, so they are refused too
- [ ] **Roll-out, before the merge:** the owner checks that the live container has both existing variables, reads the exact address at `https://<host>/cdn-cgi/access/get-identity`, and sets `CF_ACCESS_EMAIL`. The current version ignores it, so this is safe at any time. If it is missing, the new container does not start; if it is wrong, every page answers 403. Both are closed, not open, and correcting the variable fixes them
- [ ] `vite.config.ts`: remove `host: true`, which opens the dev server, without sign-in, to the whole local network. Use `pnpm dev --host` to test on a phone. The dev container forwards port 55001 from its own localhost, and the E2E tests use `localhost`: check both
- [x] `src/components/Markdown.tsx`: show an image as a link. `src/config/security-headers.ts`: add `img-src 'self' data:`. Otherwise a note written by a tricked agent, or pasted from a web page, could send data to another site as soon as it is opened
- [x] Supply chain: `minimumReleaseAge` of 7 days in a new `pnpm-workspace.yaml`, and a 7-day `cooldown` in `.github/dependabot.yml`. Dependabot's security updates do not wait; exclude such a version from the pnpm rule by hand
- [x] README: replace the advice to run without the variables on a private network, and add the "Closed origin" checks below
- [x] Tests: each missing variable in production, `ALLOW_UNAUTHENTICATED`, a built server with `NODE_ENV=development`, a wrong, missing and differently cased email, and a service token. Existing tests that parse a production environment need the new variables

**14.2: Shared operations (no change in behaviour)**

- [x] `operations.ts` in `tasks`, `notes`, `schedules` and `tags`, with the logic of every server function that has a tool. Handlers keep their validators, read the cookie, and call these
- [x] The helpers in `src/features/items/server.ts` that use `db` (`checkContentLength`, `reorderItems`) take the transaction as an argument
- [x] `rollForwardStaleTasks` stays in the handlers: a read by an agent must not move tasks
- [x] Tests: the existing server tests pass unchanged, no `operations.ts` imports `db`, and the client build holds no `drizzle-orm` or `postgres` code

**14.3: `/mcp` with the read tools**

- [x] `src/config/env.schema.mjs`: `CF_ACCESS_MCP_AUD` (64 hex characters, different from `CF_ACCESS_AUD`, needs the other `CF_ACCESS_*` variables), `CF_ACCESS_MCP_CLIENT_IDS` (client IDs of service tokens, separated by commas; none by default) and `MCP_ALLOW_WRITES` (`true` or `false`)
- [x] `src/config/access.ts`: `checkAccess(request, "app" | "mcp")` picks the one accepted audience. `"app"` needs the owner's email. `"mcp"` needs either a `common_name` from the list or the owner's email, and refuses a token with both or neither
- [x] `src/server.ts`: the branch described above, with `cache-control: no-store`
- [x] `src/features/mcp/handler.ts` (SDK set-up, zone, server instructions), `src/features/mcp/read-tools.ts`, `src/features/items/operations.ts` (`getItem`, and `searchItems` taken from `searchNotes`, which then calls it)
- [x] One wrapper around every tool, in `src/features/mcp/tool.ts`: runs it in `trackRequest` (older clients get a stream, so the response returns before the tool is done), logs the tool, id and actor, and turns unexpected errors into a generic message after logging `redactDbError(err)`. Read tools run in a read-only transaction, so that Postgres refuses a write
- [x] `maxRequestBodySize` 4 MB, `maxToolInputElements` 2,000 on each `McpServer` (the memory fix does nothing without it; `reorder_items` takes at most 1,000 ids), `maxSubscriptions: 0`, so that no open stream delays a shutdown, and the limit of 120 calls a minute
- [x] README: the variables, `TZ`, and an "Agent access" section. Add them to the tables at the end of this file
- [x] Tests, `access.test.ts` and `env.schema.test.ts`: each audience is refused on the other side, a service token is refused for `"app"`, `"mcp"` refuses another email, a client ID that is not listed, and a token with both claims or neither, and each invalid set of variables is refused
- [x] Tests, `src/server.test.ts`: `/mcp`, `/mcp?x=1` and `/x/../mcp` ask for the MCP audience; `/mcp/`, `/mcp/x`, `/MCP`, `/%6Dcp`, `//mcp`, `/mcp/../_serverFn/abc`, `/mcp%2F..%2F_serverFn/abc` and `/_serverFn/abc?path=/mcp` ask for the main one; a cross-site POST to `/mcp` is refused
- [x] Tests, MCP is off, so `/mcp` asks for the main audience and never reaches the MCP handler: without `CF_ACCESS_MCP_AUD`, both with `DEV` stubbed false and Access off, and with `DEV` true and Access on
- [x] Tests, `src/features/mcp/mcp.test.ts` with the PGlite harness: real JSON-RPC requests through `src/server.ts` in both protocol versions, GET answers 405, each tool's result, reads change no rows, an unknown `TZ`, and errors and logs hold no user content

**14.4: Go live, read-only (owner, no code)**

- [ ] Pass every "Closed origin" check first
- [ ] Do "Cloudflare set-up" parts 1 to 4, then the checks in "How to test"

**14.5: Journal and undo (no tool uses it yet)**

- [x] A custom migration: both tables, the trigger function and triggers, and the deferrable foreign keys
- [x] `src/features/agent-activity/`: `agentWrite()`, limits, clean-up, and `undoCalls(ids, { force })`. Undo locks the rows that it checks, and uses only columns that exist in both the journal and the table, so that it works after a later migration
- [x] Tests, run through `agentWrite()` with plain SQL: undo and undo of the undo give back identical tables after cascaded deletes, several calls on one row, and a tag deleted while in use; each kind of conflict; a past reminder; each limit, also after a restart; a journal failure stops the write; the owner's writes leave no journal rows

**14.6: Agent activity page**

- [x] `src/routes/_app/agents.tsx`, linked from the foot of the Tags page so that phones reach it too, with a confirmation that shows what will change
- [x] Tests: server function tests, and an E2E test that undoes a call after a conflict

**14.7: Write tools**

- [x] `src/features/mcp/write-tools.ts`, for items, reminders and tags, in one branch. Where the table above left room, the stricter reading:
  - An event gets no `date`. `delete_reminder` leaves its item, so `delete_item` deletes an event once it has no active or snoozed reminder
  - `title: null` is only for notes
  - A dismissed or completed reminder can only be deleted, or started again with a new `remindAt`
  - `color` takes a hex value or a colour name, since the app puts it in a `style` attribute
  - `reorder_items` for today takes the overdue tasks too, but they stay last: a write does not roll tasks forward either, since the server's zone may not be the owner's
  - `completed: true` on an open task is always now, also with a past `date` in the same call
  - `update_item` refuses a stale `contentVersion` also without `content`
- [x] A test that loops over all registered tools: each one without `readOnlyHint` must have a case, and undoing that case must give back identical tables. So a new tool cannot skip the journal
- [x] Tests: rows equal to those the UI creates, a stale `contentVersion`, two appends at once keep both, daylight saving for `remindAt`, strict inputs, no write tool without `MCP_ALLOW_WRITES`, and no call to the AI provider

**14.8: Allow writes (owner, no code)**

- [ ] Run `scripts/db-backup.sh` every day with cron or the host's scheduler, as the README explains for a container. Keep 30 days and a copy off the host, encrypted first (such as with `age`), and restore one into an empty database as a test
- [ ] Then set `MCP_ALLOW_WRITES=true` and do the write checks in "How to test"

**14.9: Sign-in for interactive clients (Managed OAuth; owner, no code expected)**

- [ ] Do "Cloudflare set-up" part 5
- [ ] Check discovery before any client: `curl -i -X POST https://<host>/mcp` must answer 401, and the `resource_metadata` URL in its `WWW-Authenticate` header must return JSON, not a sign-in page. Others report the path `/.well-known/cloudflare-access-protected-resource/mcp`. If this fails, use a separate host name (see "Open questions")
- [ ] Write down whether Cloudflare asks for consent before it gives a new client access. If it does not, a link from someone else could connect their client during an open session, so the exact redirect addresses are the only protection
- [ ] Try Claude Code without the service token (`claude mcp add --callback-port 8765 ...`), then the claude.ai connector, and write down here what worked

### Cloudflare set-up (owner)

This repository is public: keep the real host name, AUD tags, email address and tokens out of it.

1. In Zero Trust, create a second self-hosted Access application for the same host with the path `mcp`. The more specific path wins over the main application
2. Create one service token for each agent, with an expiry date, so that each can be switched off and is named in the journal. Keep the secrets in a password manager. Set the application's session to 15 minutes. Add a policy to the new application with the action **Service Auth** that includes only these tokens, not "Any Access Service Token". In Access settings, turn on strict service token authentication: requests with these headers then ignore cookies and Allow policies. It covers the whole Zero Trust account, so check any other service tokens first, and that normal sign-in to the app still works
3. In the main application, check that no policy has the action Service Auth or Bypass, or includes a service token or "Everyone"
4. Set `CF_ACCESS_MCP_AUD` (the new application's AUD tag), `CF_ACCESS_MCP_CLIENT_IDS`, and `TZ` for local time, on the container, and recreate it. It does not start if the tag is not valid: the log says why
5. Later, for 14.9: add an Allow policy for the owner's email address to the new application and turn on Managed OAuth in its advanced settings. Require the one identity provider that the owner uses, with multi-factor sign-in
   - Allow only exact redirect addresses: `https://claude.ai/api/mcp/auth_callback`, `https://claude.com/api/mcp/auth_callback` and, for Claude Code, `http://localhost:8765/callback`. Sources differ on whether Cloudflare accepts a plain `http` address. If not, use the service token in Claude Code
   - Keep "Allow localhost clients", "Allow loopback clients" and device authorization off. Access token 5 minutes, grant session 24 hours
   - Keep Managed OAuth off on the main application

**To turn it off:** unset `CF_ACCESS_MCP_AUD` and recreate the container. This is the certain switch, as the app then refuses every MCP token. From a phone, in Cloudflare and in this order: disable the service tokens, remove the MCP application's Allow policy, then use "Revoke existing tokens" on it. Unset only `MCP_ALLOW_WRITES` to go back to reading.

### Closed origin (owner, now and again before 14.4)

Cloudflare protects nothing that can be reached without it. Check from a device outside the home network, signed out:

- [ ] On the host, `docker ps` shows no `0.0.0.0:` or `[::]:` port for the app or for Postgres. Other containers reach them over a Docker network
- [ ] Cloudflare Tunnel connects the app, so that no port is open at all. A proxied DNS record with a firewall that only admits Cloudflare's addresses is second best, as other Cloudflare customers share those addresses
- [ ] `/`, `/healthz`, `/version.json`, `/sw.js`, `/_serverFn/x` and `/mcp` are all refused or sent to sign-in by Cloudflare, and the host's own IP address does not answer
- [ ] The only Bypass is a separate Access application for the exact icon paths `apple-touch-icon.png`, `android-chrome-192x192.png` and `android-chrome-512x512.png`, which hold no data and are needed to install the app
- [ ] No other host name, tunnel route or proxy rule points to the container
- [ ] If the tunnel has "Protect with Access" on, it lists the AUD tags of both applications, or `/mcp` stops working

### Security

- **Two audiences, one exact path** — Cloudflare and the app may read an odd path differently. The app accepts an MCP token only for the exact path `/mcp`, which only reaches the tools, so a disagreement ends in a 403 and not in access to the whole app
- **A wrong Access policy lets nobody in** — the app checks who the token is for, not only that Cloudflare signed it: the owner's email, or a listed client ID on `/mcp`. Check both claims against real tokens in 14.4
- **Prompt injection** — stored text can hold instructions, such as in a note pasted from a web page. Tool results return it as data fields, and the server instructions say that it is not a command. This lowers the risk but does not remove it: an agent that also has web or email tools can still be tricked into sending notes elsewhere. Keep approval of write tools on in interactive clients, and run unattended agents as below
- **Tool hints** — `readOnlyHint` and `destructiveHint` help clients ask for approval, but clients may ignore them, so nothing relies on them
- **No agent write sends text to xAI** — only the browser calls `processNoteWithAI`. A note without a title is sent when the owner later saves it in the app, as today. What an agent reads goes to that agent's own AI provider
- **Unattended agents get these tools and no others** — no shell, files, web or other servers, so a tricked agent has nowhere to send data. In Claude Code, with the headers in the file as `${CF_ACCESS_CLIENT_ID}` and `${CF_ACCESS_CLIENT_SECRET}`, and only the tools that the job needs:

  ```sh
  claude -p "<task>" --tools "" --strict-mcp-config --mcp-config whatidid-mcp.json \
    --permission-mode dontAsk --allowedTools "mcp__whatidid__list_tasks,mcp__whatidid__create_task"
  ```

  The flags exist in Claude Code 2.1.218. Check once that this run can use nothing else, and that the variables are filled in

**Residual risk**, which this plan does not remove:

- A stolen service token reads everything until it is disabled or expires. Undo brings back changes, not secrets
- Prompt injection can still mislead an agent, also a later one that reads what the first one wrote
- Cloudflare, the identity provider and each agent's AI provider are trusted with the data
- Whoever controls the GitHub repository or the host can remove every control here. Never give an unattended agent those credentials
- An agent that drives the owner's signed-in browser acts as the owner, outside the journal and the limits
- The host name, Cloudflare's sign-in page and its OAuth addresses stay public. The app and its data do not

### How to test

- **Setup (local, from 14.3)** — `pnpm db:seed`, `pnpm dev`, then `claude mcp add --transport http whatidid-dev http://localhost:55001/mcp`
- **Setup (hosted, 14.4)** — `claude mcp add --transport http whatidid https://<host>/mcp --header 'CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}' --header 'CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}'`. The single quotes keep the secret out of the shell history and the settings file. Set both variables from the password manager before starting Claude Code

1. Ask Claude Code "what is on my list today?". Expect the same open tasks as in the app, and no task moved
2. Hosted: send the two service token headers to `https://<host>/` and to `https://<host>/mcp/../` with `curl --path-as-is`. Expect a 401 or 403, never the app
3. Hosted: send a request to `/mcp` without the headers. Expect Cloudflare to refuse it, with nothing in the app's log
4. From 14.8: ask for a task for tomorrow, a note, and a reminder in five minutes. Expect all three in the app after returning to its tab, and a notification on time
5. From 14.8: ask it to rewrite a note, then to delete a task with subtasks, tags and a reminder. Undo both on the Agent activity page. Expect everything back as it was
6. From 14.8: let it change a task, edit the same field in the app, then undo. Expect the conflict to be shown, and nothing changed until "Undo anyway"
7. From 14.9: connect Claude Code, then claude.ai, without the service token. Expect the Cloudflare sign-in, then the same tools

- **Cleanup** — undo the test calls, and run `claude mcp remove whatidid-dev`

### Decisions (Phase 14)

- **MCP, not a REST API** — Claude Code and claude.ai use it without extra code
- **Inside the app, not a second container** — it shares the database code, limits and deploy
- **Full control with undo, not fewer tools** — the owner wants agents to do what the UI can, also unattended
- **Triggers, not code in each tool or "deleted" flags** — flags need a filter in every query, and code in each tool can miss a cascade
- **The server's time zone, not a setting of its own** — `TZ` is the standard way to set it
- **Agent reads do not roll tasks forward** — they include overdue tasks instead. The app moves them on the next visit
- **Service token first, sign-in later** — it tests the server apart from OAuth, which has the open problems below
- **Known limit: an open editor wins** — the note and task dialogs save their whole text, so saving an unsaved draft replaces what an agent wrote in the meantime, without a warning. The agent's text is still in the journal for 30 days

### Open questions

- **Does Managed OAuth work for an application with a path?** Its metadata is under `/.well-known/` on the host, outside `/mcp`, where the main application may answer with its sign-in page. Cloudflare's documentation does not say. If it fails, move the MCP application to its own host name (such as `mcp.<domain>`) that points to the same container; the app needs no change. That application must cover the **whole** host name, without a path, or the rest of the app's paths are open to the internet there
- **Does the claude.ai connector work with Managed OAuth?** Reports differ: [claude-ai-mcp #410](https://github.com/anthropics/claude-ai-mcp/issues/410) was closed without a fix, and Claude Code worked there. One unconfirmed theory is that claude.ai leaves out the `resource` parameter that Cloudflare requires. If it fails, use Claude Code and service tokens, and do not build an OAuth server here

---

## Architecture Notes

### Database Schema (ERD Summary)

**After Phase 8 migration (unified model):**

```
items ──── itemTags ──── tags
  │
  ├── itemMetadata (one-to-one, AI keywords + future embeddings)
  │
  ├── schedules (one-to-many, reminder timing + recurrence)
  │     └── scheduleHistory (audit: fired, snoozed, dismissed, task_created)
  │
  └── self-reference (parentItemId → items.id for subtasks)

pushSubscriptions (per user, for Web Push delivery)

Item types: 'task' | 'note' | 'event'
- task: completable, has subtasks, appears in day view + backlog
- note: content-first, AI-processed, appears in notes page + day view
- event: standalone reminder entry, appears in reminders page

All types share: title, content, date, tags, metadata, schedules
Behavior differs by type column + conditional UI
```

**Before Phase 8 (legacy, for reference):**

```
tasks ──── taskTags ──── tags ──── noteTags ──── notes
                                                   │
                                              noteMetadata
```

### Environment Variables

| Variable                   | Scope  | Phase | Description                                                                          |
| -------------------------- | ------ | ----- | ------------------------------------------------------------------------------------ |
| `DATABASE_URL`             | Server | 3     | PostgreSQL connection string (e.g., `postgres://whatidid:whatidid@db:5432/whatidid`) |
| `AI_PROVIDER`              | Server | 7     | `xai` (default and only value)                                                       |
| `AI_API_KEY`               | Server | 7     | xAI API key for Grok (optional — AI degrades gracefully)                             |
| `VITE_VAPID_PUBLIC_KEY`    | Client | 9     | Same public key, set at build time (client subscribes)                               |
| `VAPID_PUBLIC_KEY`         | Server | 9     | Web Push VAPID public key (server signs)                                             |
| `VAPID_PRIVATE_KEY`        | Server | 9     | Web Push VAPID private key (server-only, never exposed to client)                    |
| `VAPID_SUBJECT`            | Server | 9     | VAPID subject — `mailto:` or `https:` URL identifying the app                        |
| `CF_ACCESS_MCP_AUD`        | Server | 14    | Audience tag of the Access application for `/mcp` (optional, turns agent access on)  |
| `CF_ACCESS_MCP_CLIENT_IDS` | Server | 14    | Client IDs of the service tokens that `/mcp` accepts, separated by commas            |
| `MCP_ALLOW_WRITES`         | Server | 14    | `true` registers the write tools (default `false`)                                   |
| `TZ`                       | Server | 14    | Time zone for agents (UTC in the Docker image)                                       |

### New npm Packages by Phase

| Phase | Packages                                                       |
| ----- | -------------------------------------------------------------- |
| 2     | `@playwright/test`                                             |
| 3     | `drizzle-orm`, `postgres`, `drizzle-kit`                       |
| 4     | None (CSS-only — uses existing Tailwind CSS 4 `@theme` system) |
| 5     | `sonner` (toast notifications)                                 |
| 7     | `openai`, `@tiptap/react`, `@tiptap/starter-kit`, `@tiptap/pm` |
| 8     | None (schema migration + code refactor only)                   |
| 9B    | `rrule`                                                        |
| 9F    | `web-push`                                                     |
| 10    | TBD (auth library)                                             |
| 14    | `@modelcontextprotocol/server`                                 |
