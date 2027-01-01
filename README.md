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

The app runs at `http://localhost:55001` by default. Only this computer can reach it; to test on a phone, run `pnpm dev --host`. The dev server has no sign-in, so stop it afterwards.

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

A built server does not start without the [Cloudflare Access](#cloudflare-access) variables. To run one locally without them, reachable only from this computer:

```sh
ALLOW_UNAUTHENTICATED=true HOST=127.0.0.1 pnpm start
```

Or set both variables in `.env`.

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
pnpm build && ALLOW_UNAUTHENTICATED=true HOST=127.0.0.1 pnpm start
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

The server accepts subscriptions only from the push services of these browsers (Google, Mozilla, Apple and Microsoft).

The `/reminders` page surfaces a permission banner that walks users through granting permission and subscribing.

## Production Deployment

> **The app has no login page.** It has one user and relies on Cloudflare Access to sign them in, so the server does not start without the three `CF_ACCESS_*` variables below. Never expose it directly to the internet, and check that the [origin is closed](#closed-origin).

The image is published to GHCR by `.github/workflows/deploy.yml` on every push to `main`. The runtime container expects:

- `DATABASE_URL` — required. Migrations are applied automatically on container start by `boot.mjs` (idempotent — drizzle tracks applied migrations via the `__drizzle_migrations` table).
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` — required for push notifications. The image build takes the public key as `VITE_VAPID_PUBLIC_KEY` from the `VAPID_PUBLIC_KEY` repository variable, and the deploy workflow fails if that is empty.
- `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `CF_ACCESS_EMAIL` — required. See [Cloudflare Access](#cloudflare-access).
- `CF_ACCESS_MCP_AUD`, `CF_ACCESS_MCP_CLIENT_IDS`, `MCP_ALLOW_WRITES` (optional) — let AI agents connect. Off by default. See [Agent access](#agent-access-mcp).
- `TZ` (optional) — your time zone, such as `Europe/London`. Agents use it for "today". Without it, the container uses UTC. The app itself uses the browser's zone.
- `AI_API_KEY` (optional) — turns on AI titles and keywords for notes. **It sends note text to xAI** (`api.x.ai`): each time you save a note without a title, up to the first 1,000 characters of its text go out to extract keywords, and again to write a title if the text is longer than 80 characters. Tasks and reminders are not sent. Without the key, nothing is sent and notes work as normal.

The container exits at start-up if a server variable is invalid.

### Cloudflare Access

The server checks the `Cf-Access-Jwt-Assertion` token that Cloudflare Access adds to every request: signature, issuer, audience, expiry and email address. This stops other containers on the same network from reaching your data.

- `CF_ACCESS_TEAM_DOMAIN` — the team domain, such as `team.cloudflareaccess.com` (a leading `https://`, trailing slashes and capitals are ignored)
- `CF_ACCESS_AUD` — the 64-character Application Audience (AUD) tag of the Access application
- `CF_ACCESS_EMAIL` — your email address exactly as Access reports it: sign in, open `https://<host>/cdn-cgi/access/get-identity` and copy `email`. Capitals are ignored

A production server (`NODE_ENV` unset or `production`), and any built server whatever `NODE_ENV` says, does not start unless all three are set. Setting one or two is always an error. `ALLOW_UNAUTHENTICATED=true` only permits all three to be unset: the check is then off, anyone who can reach the server can read, change and delete all data, and the log warns at each start. Do not use it on a deployed server. With the three set, the flag has no effect.

**Upgrading:** set `CF_ACCESS_EMAIL` on the running container before you deploy this version; older versions ignore it. Without it the new container does not start, and with a wrong value every page answers 403.

**The Access policy should allow only you**, for example an Allow policy that includes just your email address. Do not use a rule such as "Everyone" or a whole email domain. As a second line of defence, the server refuses a token for any other email address, and service tokens, which have none. Only `/mcp` accepts service tokens, if you [turn it on](#agent-access-mcp).

The server downloads the signing certificates from the team domain, so the container needs outbound HTTPS. It answers 403 to a missing or invalid token, or one for another email address, and 503 while it cannot load the certificates; the log gives the reason. If you are locked out by a wrong value, correct it and recreate the container.

Two things do not need a token at the container, though Cloudflare Access still protects them from outside:

- `/healthz` and `/healthz/scheduler`
- Static files: scripts, styles, icons, `/sw.js`, `/site.webmanifest` and `/version.json`. They hold no personal data.

Push notifications arrive through the browser's push service, so they keep working when the Access session has expired. Opening one then leads to the sign-in page.

The server also refuses state-changing requests and server function calls (`/_serverFn/`) that a browser sends from another site.

### Agent access (MCP)

AI agents can read your tasks, notes, reminders and tags through an [MCP](https://modelcontextprotocol.io) server at `/mcp`. It is off until you set `CF_ACCESS_MCP_AUD`, and read-only until you [allow changes](#letting-agents-change-data). What an agent reads goes to that agent's AI provider.

`/mcp` needs an Access application of its own, so that an agent's token opens nothing else:

1. Pass every [closed origin](#closed-origin) check first.
2. In Zero Trust, create a second self-hosted application for the same host with the path `mcp`. Set its session to 15 minutes.
3. Create one service token for each agent, with an expiry date. Add a policy to the new application with the action **Service Auth** that includes only these tokens, not "Any Access Service Token".
4. Check that no policy of the main application has the action Service Auth or Bypass, or includes a service token or "Everyone".
5. Set these on the container and recreate it:
   - `CF_ACCESS_MCP_AUD` — the AUD tag of the new application. It must differ from `CF_ACCESS_AUD`, and needs the three variables above
   - `CF_ACCESS_MCP_CLIENT_IDS` — the client IDs (not the secrets) of the service tokens, separated by commas, such as `0123abcd.access,4567cdef.access`. Without it, `/mcp` accepts only a token for `CF_ACCESS_EMAIL`
   - `TZ` — your time zone. An unknown name counts as UTC, with a warning in the log

Then connect an agent, such as Claude Code. The single quotes keep the secret out of your shell history and the settings file, so set both variables before you start Claude Code:

```sh
claude mcp add --transport http whatidid https://<host>/mcp \
  --header 'CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}' \
  --header 'CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}'
```

All agents together can make 300 requests and 120 tool calls a minute, and 3 tool calls at once. A database query stops after 5 seconds. The log names the client ID of each request, and the tool and item's id of each call that runs or is refused for a limit, and never your text.

**A note can trick an agent.** Text that you pasted from a web page can hold instructions. The server tells agents not to follow them, but that is no guarantee, so do not give an unattended agent other tools that can send data elsewhere, such as web, email or a shell.

**To turn it off,** unset `CF_ACCESS_MCP_AUD` and recreate the container. To block one agent, disable its service token in Cloudflare or remove its client ID.

In the dev server, `/mcp` is on and needs no sign-in, as long as the `CF_ACCESS_*` variables are unset:

```sh
claude mcp add --transport http whatidid-dev http://localhost:55001/mcp
```

A built server without Cloudflare Access never serves `/mcp`.

#### Letting agents change data

Set `MCP_ALLOW_WRITES=true` and recreate the container. Agents then get tools to create, change, reorder and delete tasks, notes, reminders and tags, as you can in the app. This applies to every agent that can connect. Before you turn it on, run `scripts/db-backup.sh` every day and keep the copies on another machine: the history below is in the same database, so it is lost with it.

- **Undo** — each change is recorded with what was there before. The **Agent activity** page, linked from the foot of the Tags page, lists the changes and undoes one, or everything since a point. The history holds 30 days, including text that an agent deleted. Agents cannot read, undo or delete it.
- **Limits** — all agents together can make 60 changes a minute and 1,000 a day, and delete 50 items, tags and reminders an hour, counting the subtasks and reminders that go with them. They cannot add a repeating reminder while 50 are active, and cannot change anything once the history takes 500 MB. A change over a limit is not saved, and you get a notification, at most one an hour.
- **Your edits** — to replace the content of an item, an agent must name the version of that content, which it gets only with the end of a full read or by writing all of it itself, so it cannot replace text that you have changed since. Adding to the end, deleting, and changing titles, dates and tags have no such check, only undo. The reverse is not true: saving a dialog that you opened earlier replaces what an agent wrote in a field that you edited.
- **Times** — reminders use `TZ` unless the agent gives an offset, and must be in the future.
- **No AI provider** — a change by an agent sends nothing to xAI. If you later save an untitled note in the app, that is sent as usual.

Keep the approval of these tools on in interactive clients. To go back to reading, unset `MCP_ALLOW_WRITES` and recreate the container.

### Closed origin

Cloudflare protects nothing that can be reached without it. Check this after setting up, and again after changing the network, from a device outside your home network, signed out:

- On the host, `docker ps` shows no `0.0.0.0:` or `[::]:` port for the app or for Postgres. Other containers reach them over a Docker network.
- Cloudflare Tunnel connects the app, so that no port is open at all. A proxied DNS record with a firewall that only admits Cloudflare's addresses is second best, as other Cloudflare customers share those addresses.
- `/`, `/healthz`, `/version.json`, `/sw.js`, `/_serverFn/x` and `/mcp` are all refused or sent to sign-in by Cloudflare, and the host's own IP address does not answer.
- The only Bypass is a separate Access application for the exact icon paths `apple-touch-icon.png`, `android-chrome-192x192.png` and `android-chrome-512x512.png`, which hold no data and are needed to install the app.
- No other host name, tunnel route or proxy rule points to the container.
- If the tunnel has "Protect with Access" on, it lists the AUD tag of every Access application for this host.

### Health and shutdown

`GET /healthz` returns `200 ok` when the app and the database respond, and `503 unavailable` otherwise. The image's `HEALTHCHECK` uses it, so `docker ps` shows the state. Docker does not restart an unhealthy container by itself, but a proxy such as Traefik stops routing to it. The `HEALTHCHECK` uses `--start-interval`, which needs Docker Engine 25 or later to take effect.

`GET /healthz/scheduler` returns `200 ok` when the reminder scheduler had a successful run in the last 3 minutes, and `503 unavailable` otherwise. It does not affect the container's health, so point a monitor at it if you want to be told. The log also reports a stale scheduler.

On `SIGTERM` (`docker stop`) the server stops the scheduler, finishes the current scheduler run and open requests, closes the database and exits. It gives up after 9 seconds.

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

| Variable                   | Used by         | Required | Description                                                              |
| -------------------------- | --------------- | -------- | ------------------------------------------------------------------------ |
| `DATABASE_URL`             | Server, scripts | Yes      | PostgreSQL connection string                                             |
| `VITE_APP_NAME`            | Client build    | Yes      | App name; the client throws without it                                   |
| `VITE_VAPID_PUBLIC_KEY`    | Client build    | No       | Same value as `VAPID_PUBLIC_KEY`; the browser needs it to subscribe      |
| `VAPID_PUBLIC_KEY`         | Server          | No       | Web Push public key                                                      |
| `VAPID_PRIVATE_KEY`        | Server          | No       | Web Push private key (or Docker secret `vapid_private_key`)              |
| `VAPID_SUBJECT`            | Server          | No       | `mailto:` or `https:` contact for the push service                       |
| `CF_ACCESS_TEAM_DOMAIN`    | Server          | Prod     | Cloudflare Access team domain; set all three `CF_ACCESS_*` or none       |
| `CF_ACCESS_AUD`            | Server          | Prod     | Application Audience tag of the Access application                       |
| `CF_ACCESS_EMAIL`          | Server          | Prod     | The only email address the server accepts                                |
| `ALLOW_UNAUTHENTICATED`    | Server          | No       | `true` allows a production server with no `CF_ACCESS_*` set              |
| `CF_ACCESS_MCP_AUD`        | Server          | No       | Audience tag of the Access application for `/mcp`; turns agent access on |
| `CF_ACCESS_MCP_CLIENT_IDS` | Server          | No       | Client IDs of the service tokens that `/mcp` accepts, comma-separated    |
| `MCP_ALLOW_WRITES`         | Server          | No       | `true` lets agents change data; `false` by default                       |
| `TZ`                       | Server          | No       | Time zone for agents, such as `Europe/London`; the image uses UTC        |
| `AI_PROVIDER`              | Server          | No       | `xai` (default and only value)                                           |
| `AI_API_KEY`               | Server          | No       | xAI API key (or Docker secret `ai_api_key`)                              |
| `NODE_ENV`                 | Server          | No       | `development`, `production` (default) or `test`                          |
| `PORT`                     | Server          | No       | Port of the built server, default 3000                                   |
| `HOST`                     | Server          | No       | Address the built server listens on, default all                         |
| `ALLOW_DB_SEED`            | `db:seed`       | No       | `1` allows seeding a database whose name does not end in `_test`         |

"Prod" means required in production, unless `ALLOW_UNAUTHENTICATED=true`. An empty value counts as unset for the server variables. `VITE_*` values are fixed at build time.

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
  features/{domain}/   # Feature modules (items, tasks, tags, notes, events, schedules, ai, mcp)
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
