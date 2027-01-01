---
applyTo: "src/db/**"
---

# Database Instructions (Drizzle + PostgreSQL)

## Schema Conventions (`src/db/schema.ts`)

- Use `pgTable` from `drizzle-orm/pg-core`
- Owning tables (`items`, `tags`, `pushSubscriptions`, `notificationDeliveries`, `agentCalls`) have a `userId` text column; child tables are scoped through `items.userId`
- Use `text` for IDs — generate with a prefix pattern (e.g., `tsk_`, `nte_`, `evt_`, `tag_`, `sch_`)
- Use `text` for dates — store as ISO 8601 strings
- Sort order is a `text` fractional-indexing key (`fractional-indexing`)
- Recurrence rules (`schedules.rrule`) are iCalendar RRULE strings stored as `text`, not JSON
- Foreign keys: use `.references(() => otherTable.id)` with explicit `onDelete` behavior

## Client Singleton (`src/db/index.ts`)

```typescript
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "./schema";

const client = postgres(process.env.DATABASE_URL!);
export const db = drizzle(client, { schema });
```

## Environment

- `DATABASE_URL` env var is required (e.g., `postgres://whatidid:whatidid@db:5432/whatidid`)
- Dev: provided by the devcontainer's docker-compose Postgres service
- Prod: set via deployment config

## Migrations

- Generate: `pnpm db:generate`
- Apply: `pnpm db:migrate`
- Never edit a migration that has shipped; for hand-written SQL use `pnpm db:generate --custom`
- `when` in `drizzle/meta/_journal.json` must increase with each entry, or drizzle skips the migration
- `boot.mjs` applies migrations on production start
- A new table that agents can change needs the `agent_journal` and `agent_journal_truncate` triggers and deferrable foreign keys, and so does a foreign key that is created again: see migration 0015 and the comment in `schema.ts`
- Seed data in `src/db/seed.ts` — `pnpm db:seed` deletes all data first and refuses unless the database name ends in `_test` or `ALLOW_DB_SEED=1`

## Query Patterns

- Import `eq`, `and`, `desc`, `asc`, `sql` from `drizzle-orm` as needed
- Always filter by `userId` in queries
- Use `db.select().from(table)` for reads
- Use `db.insert(table).values({...})` for creates
- Use `db.update(table).set({...}).where(...)` for updates
- Use `db.delete(table).where(...)` for deletes
- For related rows, use `db.query.table.findMany({ with: { relation: true } })`
