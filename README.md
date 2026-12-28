# whatIdid

A personal task tracker, notes system, and reminder app with AI-powered features. Built as a **Progressive Web App (PWA)**, installable on mobile and desktop. It needs a network connection.

## Tech Stack

- **Framework:** React 19 + TanStack Start (full-stack SSR)
- **Database:** PostgreSQL via Drizzle ORM
- **Styling:** Tailwind CSS 4 with OKLCH design tokens
- **PWA:** Hand-rolled service worker (`public/sw.js`) for push notifications and update prompts
- **Testing:** Vitest (unit), Playwright (E2E)

## Development

```sh
pnpm install
pnpm db:migrate   # needs DATABASE_URL in your shell
pnpm dev
```

The app runs at `http://localhost:55001` by default.

### Database

```sh
pnpm db:generate   # Generate Drizzle migrations
pnpm db:migrate    # Run migrations
pnpm db:seed       # Seed sample data (deletes all existing data)
pnpm db:studio     # Open Drizzle Studio
```

`db:seed` refuses to run unless the database name ends in `_test`. To seed your development database for the first time, run `ALLOW_DB_SEED=1 pnpm db:seed`. This deletes everything in it.

### Testing

```sh
pnpm test          # Unit tests (Vitest; SQL tests use PGlite, no Postgres needed)
pnpm test:e2e      # E2E tests (Playwright)
pnpm test:e2e:ui   # Playwright UI mode
```

E2E tests re-seed the database in `DATABASE_URL`, so give them their own. Create it once (`CREATE DATABASE whatidid_test;`), stop any running dev server, then run:

```sh
DATABASE_URL=postgres://whatidid:whatidid@db:5432/whatidid_test pnpm test:e2e
```

### Build & Preview

```sh
pnpm build         # Production build and type check
pnpm start         # Start the built server (no migrations; the Docker image runs boot.mjs)
```

The app ships a hand-rolled service worker at `public/sw.js` (copied to the Nitro output directory during build). It handles `push`, `notificationclick`, and skip-waiting for reload prompts. It does not precache assets.

Reminder notifications are delivered at least once: failed sends are retried up to 5 times within a day, and a crash mid-send can produce a duplicate.

## PWA

The app is a fully installable Progressive Web App:

- **Installable** — "Add to Home Screen" on mobile, install button on desktop browsers
- **Standalone mode** — runs without browser chrome when installed (`display: standalone`)

### PWA Configuration

- **Service worker:** Hand-rolled `public/sw.js` — handles `push` / `notificationclick` events and SKIP_WAITING messages
- **Manifest:** `public/site.webmanifest`
- **Updates:** a new service worker takes over as soon as it installs
- **Icons:** 192x192 and 512x512 PNG icons in `public/`, plus maskable variant

### Testing the PWA locally

To test PWA behavior against a production build:

```sh
pnpm build && pnpm start
```

Then open in Chrome, check the Application tab in DevTools for the service worker and manifest.

### Browser support for push notifications

Web Push works in all modern browsers but has platform-specific quirks. If a subscription appears to succeed but no notification ever arrives, check the matrix below:

| Browser                         | Requirement                                                                                                                                                |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chrome / Edge (desktop)         | Works out of the box.                                                                                                                                      |
| Firefox (desktop)               | Works out of the box.                                                                                                                                      |
| **Brave (desktop)**             | Enable `brave://settings/privacy` → "Use Google services for push messaging" **and** install the app as a PWA. Without both, subscriptions silently no-op. |
| **Safari (iOS / iPadOS 16.4+)** | Must be installed via Share → **Add to Home Screen**. Push is not delivered to tabs in mobile Safari.                                                      |
| **Safari (macOS Sonoma+)**      | Must be installed via File → **Add to Dock**. Push is not delivered to regular Safari windows.                                                             |
| Chrome / Edge (Android)         | Works out of the box.                                                                                                                                      |

The `/reminders` page surfaces a permission banner that walks users through granting permission and subscribing.

## Production Deployment

> **The app has no login.** Anyone who can reach it can read, change and delete all data. Run it only on a private network (for example a VPN) or behind a proxy that authenticates every request (production uses Cloudflare Access). Never expose it directly to the internet.

The image is published to GHCR by `.github/workflows/deploy.yml` on every push to `main`. The runtime container expects:

- `DATABASE_URL` — required. Migrations are applied automatically on container start by `boot.mjs` (idempotent — drizzle tracks applied migrations via the `__drizzle_migrations` table).
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` — required for push notifications. The image build takes the public key as `VITE_VAPID_PUBLIC_KEY` from the `VAPID_PUBLIC_KEY` repository variable, and the deploy workflow fails if that is empty.
- `AI_API_KEY` (optional) — AI title/keyword generation degrades gracefully when absent.

The container exits at start-up if a server variable is invalid.

### Back up before deploying

A new image migrates the database as soon as it starts, so **take a backup before deploying it**. The scripts read `DATABASE_URL` and need `pg_dump` / `pg_restore` of the same major version as the server (a newer `pg_restore` can fail on an older server).

```sh
scripts/db-backup.sh        # writes backups/whatidid-<UTC time>.dump
```

Without the Postgres client tools installed, run it in a container that can reach the database (change the `postgres:17-alpine` tag to match the server's major version, and add `--network <name>` if needed):

```sh
docker run --rm -e DATABASE_URL -v "$PWD:/app" -w /app postgres:17-alpine sh scripts/db-backup.sh
```

The dump holds all your data. Keep a copy off the database host.

To restore (steps 2 and 3 can run in that same container, with their command in place of `sh scripts/db-backup.sh`):

1. Stop the app container.
2. Set the current database aside and create an empty one. Connect to the `postgres` database with the same credentials:

   ```sh
   psql "postgres://<user>:<password>@<host>:5432/postgres" \
     -c 'ALTER DATABASE whatidid RENAME TO whatidid_broken' \
     -c 'CREATE DATABASE whatidid'
   ```

3. Run `scripts/db-restore.sh backups/<file>.dump`. It restores everything or nothing, and fails if the database is not empty.
4. Start the image you ran before (`ghcr.io/<owner>/whatidid:<commit sha>`), since `latest` would migrate the restored data again.
5. Once the app looks right, drop `whatidid_broken`.

## Environment Variables

| Variable                | Used by         | Required | Description                                                             |
| ----------------------- | --------------- | -------- | ----------------------------------------------------------------------- |
| `DATABASE_URL`          | Server, scripts | Yes      | PostgreSQL connection string                                            |
| `VITE_APP_NAME`         | Client build    | Yes      | App name; the client throws without it                                  |
| `VITE_VAPID_PUBLIC_KEY` | Client build    | No       | Same value as `VAPID_PUBLIC_KEY`; the browser needs it to subscribe     |
| `VAPID_PUBLIC_KEY`      | Server          | No       | Web Push public key                                                     |
| `VAPID_PRIVATE_KEY`     | Server          | No       | Web Push private key (or Docker secret `vapid_private_key`)             |
| `VAPID_SUBJECT`         | Server          | No       | `mailto:` or `https:` contact for the push service                      |
| `AI_PROVIDER`           | Server          | No       | `xai` (default and only value)                                          |
| `AI_API_KEY`            | Server          | No       | xAI API key (or Docker secret `ai_api_key`)                             |
| `NODE_ENV`              | Server          | No       | `development`, `production` (default) or `test`                         |
| `PORT`                  | Server          | No       | Port of the built server, default 3000                                  |
| `ALLOW_DB_SEED`         | `db:seed`       | No       | `1` allows seeding a database whose name does not end in `_test`        |

An empty value counts as unset for the server variables. `VITE_*` values are fixed at build time.

Where local commands read them from (a variable already set in your shell always wins):

| Command                                       | Env files read                  |
| --------------------------------------------- | ------------------------------- |
| `pnpm dev`, `pnpm build`, `pnpm test`         | `.env`, `.env.local`, per mode  |
| `pnpm db:generate`, `pnpm db:studio`          | `.env`                          |
| `pnpm start`                                  | `.env`                          |
| `pnpm db:migrate`, `pnpm db:seed`, `boot.mjs` | none: export them in your shell |

> Never commit secrets or API keys. `.env*` files are ignored by git and Docker, except `.env.example`.

## Project Structure

```
src/
  features/{domain}/   # Feature modules (items, tasks, tags, notes, events, schedules, ai)
  components/          # Shared UI components
  components/ui/       # Primitive UI components (button, drawer, input, etc.)
  routes/              # File-based routes (TanStack Router)
  db/                  # Database schema, client, seed data
  config/              # Environment configuration
  styles/              # CSS and design tokens
  hooks/               # Custom React hooks
  tests/               # Test setup and mocks
  utils/               # Shared utilities
public/                # Static assets, icons, manifest
e2e/                   # Playwright E2E tests
```

See `.github/PLAN.md` for the full implementation plan and `.github/copilot-instructions.md` for coding conventions.
