---
applyTo: "**/server.ts"
---

# Server Function Instructions

## Pattern

Every server function in `src/features/{domain}/server.ts` follows this structure:

```typescript
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { db } from "~/db";
import { tableName } from "~/db/schema";
import { eq, and } from "drizzle-orm";

export const fetchItems = createServerFn({ method: "GET" })
  .inputValidator(z.object({ id: z.string().min(1) }))
  .handler(async ({ data }) => {
    return db.select().from(tableName).where(eq(tableName.id, data.id));
  });
```

## Rules

- Use `GET` for read operations, `POST` for writes (create, update, delete)
- Always validate input with `.inputValidator()` using Zod schemas
- Query the database directly via Drizzle — no HTTP calls to external APIs (except the AI provider and Web Push)
- Scope every query by `DEFAULT_USER_ID` from `~/db/user`. Never take a `userId` as input; see "Auth" in `.github/copilot-instructions.md`
- Delete server functions nothing calls: each one is a public endpoint
- Return typed data — avoid `as any` or untyped responses
- Server functions for a feature live in its `server.ts` (AI note processing is in `features/notes/ai.ts`)
- Keep handlers focused — complex logic should be extracted to utility functions
- Log meaningful info for debugging: `console.info('Updating task', data.id)`
