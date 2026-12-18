# Prismage

Project-centric SPA for a software team. React + TypeScript front end, Hono API,
Postgres (Drizzle), deployed on Vercel. See `docs/PLAN.md` and `docs/specs/`.

## Requirements

- Node.js >= 22
- Postgres 16 (Docker, or a native install)
- npm (workspaces: `shared`, `server`, `web`, `cli`)

## First run

```bash
npm install
cp .env.example .env.local
docker compose up -d
npm run db:migrate
npm run dev
```

Open http://localhost:5173. The API listens on http://localhost:3001 and Vite
proxies `/api` to it.

### Without Docker (native Postgres)

This machine has no Docker, so the local database was installed natively. Any
Postgres 16 instance works; the database names must be `prismage` and
`prismage_test`:

```bash
sudo apt-get install -y postgresql postgresql-contrib
sudo pg_ctlcluster 16 main start
sudo -u postgres psql -c "ALTER USER postgres PASSWORD 'postgres';"
sudo -u postgres createdb prismage
sudo -u postgres createdb prismage_test
```

Then point `DATABASE_URL` and `DATABASE_URL_TEST` in `.env.local` at that
instance (defaults match the native setup above).

## Scripts

| Script                | What it does                                                |
| --------------------- | ----------------------------------------------------------- |
| `npm run dev`         | Vite (5173) + API dev server (3001) together                |
| `npm run build`       | Type-check and build the SPA into `web/dist`                |
| `npm run typecheck`   | `tsc --noEmit` for shared, server and web                   |
| `npm run lint`        | ESLint (flat config, including `i18next/no-literal-string`) |
| `npm test`            | Vitest, server and web projects                             |
| `npm run db:generate` | Generate SQL migrations into `drizzle/`                     |
| `npm run db:migrate`  | Apply migrations to `DATABASE_URL`                          |
| `npm run db:studio`   | Open Drizzle Studio                                         |
| `npm run format`      | Format with Prettier                                        |

`dev`, `db:*` and `format` load `.env.local` via `node --env-file-if-exists`;
CI passes environment variables directly.

## Layout

```
api/index.js        Vercel entry (re-exports the bundled server, server/dist/vercel.mjs)
server/             Hono app, routes, services, authz, db
shared/             zod schemas, types, constants (browser-safe)
web/                Vite + React SPA
drizzle/            generated SQL migrations
```

## Environment

See `.env.example` for the full list (Web Push ships disabled; activation is gated by
[`docs/push-runbook.md`](docs/push-runbook.md)); `server/src/lib/env.ts` validates it at
startup and reports the missing field names.

| Variable                | Purpose                                                                    |
| ----------------------- | -------------------------------------------------------------------------- |
| `DATABASE_URL`          | Postgres connection string (`sslmode=require` on Neon)                     |
| `APP_URL`               | Public SPA origin; OAuth callbacks are derived from it, never from headers |
| `GOOGLE_CLIENT_ID`      | Google OAuth web client                                                    |
| `GOOGLE_CLIENT_SECRET`  | Google OAuth web client secret                                             |
| `INITIAL_ADMIN_EMAIL`   | First account allowed to log in; becomes the admin                         |
| `BLOB_READ_WRITE_TOKEN` | Vercel Blob store token (private store)                                    |
| `DATABASE_URL_TEST`     | Test-only database; must differ from `DATABASE_URL`                        |

`DATABASE_URL` and `APP_URL` are enough for database tools and `/api/health`;
the other variables are required by the features that use them. Secrets never
go into the repository and are never prefixed with `VITE_`.

## Tests

`npm test` runs Vitest for the server (Node environment) and web (jsdom)
projects. Database-backed tests need a migrated `DATABASE_URL_TEST`, which must
differ from `DATABASE_URL`.

## Temporary password login

A provisional email/password login next to Google SSO, for the period before SSO
is available to everyone. It is **off by default** and **must stay off in
production**. Remove it (route, `users.password_hash`, login form, script) once
SSO is the only login.

- Enable locally with `PASSWORD_LOGIN_ENABLED=true` (only the exact value `true`
  counts). When off, `POST /api/auth/password` answers 404 and the login page
  shows only Google.
- There is no UI to set a password. Run
  `PRISMAGE_NEW_PASSWORD='...' npm run user:set-password -- user@example.com`;
  the password is read from the environment, never from argv. The user must exist.
- Failed logins share one 401 response; after 5 failures per email or per IP in
  15 minutes the API answers 429. The limit is in memory, per process.

## Deployment

One Vercel project, Node runtime (never Edge: the Postgres driver needs TCP).
`vercel.json` holds the build (`npm run build`), the output directory
(`web/dist`), the rewrites (`/api/*` to the single function, everything else to
`index.html`) and the security headers. Static files are served before the
rewrites, so unknown `/api/*` paths still reach Hono and answer a JSON 404.
Migrations are never run by the build. Do not run `vercel dev` locally.

### Security headers

Applied to every response by `vercel.json`:

| Header                    | Value                                                                                                                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Content-Security-Policy` | `default-src 'self'`, `script-src`/`style-src 'self' 'unsafe-inline'`, `worker-src`/`manifest-src 'self'`, `img-src`/`media-src`/`frame-src`/`connect-src` self plus Google avatars and the Blob store hosts; `connect-src` also allows the Blob upload API `https://vercel.com/api/blob/` |
| `X-Content-Type-Options`  | `nosniff`                                                                                                                                                                |
| `Referrer-Policy`         | `strict-origin-when-cross-origin`                                                                                                                                        |
| `X-Frame-Options`         | `DENY`                                                                                                                                                                   |

`'unsafe-inline'` is required twice: `web/index.html` runs the theme bootstrap
script before first paint, and Radix sets inline `style` attributes. Replacing
it needs a nonce or a hash pipeline in the Vite build. `media-src` and
`frame-src` carry the Blob hosts because files over 4 MB are downloaded through
signed Blob URLs and previewed inline (mp4 in a video element, PDF in an
iframe). `frame-ancestors` stays `'none'`: Prismage never embeds itself.
NOT VERIFIED: the exact Blob hostnames (`*.public.blob.vercel-storage.com`,
`*.private.blob.vercel-storage.com`, `blob.vercel-storage.com`) and whether the
whole policy fits the running app, including the signed-URL media and PDF
previews; confirm them in the browser console after the first preview deploy.

### Production environment checklist

Set these in the Vercel project (Production scope) before the first real
deploy:

1. `DATABASE_URL` — the Neon production branch connection string.
2. `APP_URL` — the production origin, e.g. `https://prismage.example.com`, no
   trailing slash.
3. `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` — Google OAuth web client.
4. `INITIAL_ADMIN_EMAIL` — the maintainer's address; it becomes the admin on
   first login.
5. `BLOB_READ_WRITE_TOKEN` — injected by linking the private Blob store
   (`BLOB_READ_WRITE_TOKEN` is the name Vercel injects).
6. Google OAuth: authorized JavaScript origin `APP_URL`, authorized redirect URI
   `<APP_URL>/api/auth/google/callback`. Google login works only on production
   and localhost because redirect URIs are exact.

Google, Neon and Blob credentials are created by the maintainer; they never
enter the repository.

### Previews

Preview deployments are disabled, or pointed at a separate Neon branch database
and a development Blob store. A preview never touches production resources, and
production migrations never run there.

### Migrations

Vercel builds do not migrate. Before promoting a deploy, the maintainer runs
the committed migrations against the production database from a machine that
has the production `DATABASE_URL`:

```bash
DATABASE_URL='postgres://…' npm run db:migrate
```

Applied migrations are immutable; every later change is a new generated
migration (`npm run db:generate`).

### Post-deploy smoke checklist

Run once after the first production deploy and after any change to auth, the
database connection or the Blob store:

1. `GET /api/health` returns `200` with `{"status":"ok","db":true}`.
2. `GET /api/does-not-exist` returns the JSON `NOT_FOUND` body, not the SPA HTML.
3. A deep link such as `/projects/<id>` reloads correctly in the browser.
4. Login with Google works; the account's admin flag is correct. Admin mode starts
   off and enables the admin navigation/banner only for admins.
5. Create a client and a project; both appear in their lists after reload.
6. Upload a file to a project, download it, and confirm a second account without
   access gets `404`.
7. In admin mode, add a user to a team on Admin → Teams and give that team access
   in a project's Edit dialog. Restrict an asset link to another team and confirm
   the user loses it immediately, then confirm access to the project is revoked
   when they leave the team. Confirm `read` cannot edit access, `write` can, and
   an admin in no team of the project gets `404`. Recover orphan access from
   Admin → Projects.
