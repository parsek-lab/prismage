# 01 — Bootstrap

Goal: empty-but-running full stack with tooling, i18n, DB connection, one health endpoint, every dependency and shadcn component installed. No business features.

Work in the existing clone `/home/bandgaze/projects/prismage/prismage-app` (it has an `Initial commit` and a Bitbucket template `.gitignore`). Do not `git init`, do not rewrite history.

## Deliverables

1. Replace `.gitignore`: `node_modules/`, `dist/`, `.env*` except `.env.example`, `.vercel/`, `coverage/`, `playwright-report/`, `test-results/`, `.DS_Store`. Keep the existing `docs/` and `AGENTS.md` untouched.
2. Root `package.json` (workspaces `web`, `server`, `shared`), `tsconfig.base.json` (strict), per-workspace tsconfig, `.editorconfig`, ESLint flat config + Prettier.
3. Install every library listed in `00-architecture.md` (exact pins for `arctic` and `@vercel/blob` as stated there), commit `package-lock.json`.
4. Root scripts: `dev`, `build`, `typecheck`, `lint`, `test`, `db:generate`, `db:migrate`, `db:studio`. `dev` and DB scripts load root `.env.local` (`node --env-file`); CI passes env vars directly. `build` must work from a clean checkout (no reliance on uncommitted build artifacts of `shared`).
5. `shared/`: `healthResponseSchema` (`{ status: 'ok', db: boolean }`), the supported-locale list `['en']`, and an `index.ts` that later features extend with one export line each.
6. `server/`: Hono app with `GET /api/health` (runs `select 1`; on failure HTTP 503 with `db: false`), JSON 404 for unknown `/api/*`, error handler producing the standard error format, env validation (DB + `APP_URL` only), drizzle client, `server/src/db/schema/index.ts` (empty barrel) and `enums.ts`, `drizzle.config.ts` with output at repo-root `drizzle/` (no placeholder migration). `src/dev.ts` for local; `api/index.ts` default-exports the app.
7. `web/`: Vite + React + TS, Tailwind, shadcn/ui initialized (`components.json`, `cn`, base theme), react-router, react-query provider, layout shell (header, content area), page `/` showing the app name and API health. Install these shadcn components now: `button card table dialog form input select badge tabs dropdown-menu sonner command popover accordion collapsible toggle-group textarea calendar checkbox avatar label separator skeleton tooltip`.
8. i18n: `i18next` configured, default/fallback `en`, namespaces from `web/src/i18n/locales/en/*.json`, a namespace list that features extend with one line, `eslint-plugin-i18next` active. A test fails if a key used via `t('...')` is missing from `en`.
9. `docker-compose.yml` with `postgres:16`, databases `prismage` and `prismage_test` (init script). If Docker is unavailable, report it and document native Postgres instead.
10. `README.md`: first-run steps (install, copy `.env.example` to `.env.local`, `docker compose up -d`, `npm run db:migrate`, `npm run dev`).
11. `vercel.json` exactly as in `00-architecture.md`. Do NOT run any `vercel` command.
12. `bitbucket-pipelines.yml`: Node 22 image, `npm ci`, then typecheck, lint, test (Postgres 16 service, `DATABASE_URL_TEST` set) and build; cache npm.
13. Tests: health route (db up; db down via an injected failing client), JSON 404 for unknown API path, i18n key check.

## Out of scope

Auth, tables, feature pages, deployment. Must run without Google/Blob credentials.

## Acceptance criteria

- Fresh clone + README steps → `npm run dev` serves the SPA at 5173 showing API status "ok".
- `curl localhost:3001/api/health` → `{"status":"ok","db":true}`; with DB stopped → 503 and `db:false`; `curl localhost:3001/api/nope` → JSON 404.
- `npm run typecheck && npm run lint && npm test && npm run build` pass.
- A hardcoded string in a component makes `npm run lint` fail (verify once, then revert).
- One commit `feat(core): bootstrap` on top of `Initial commit`, not pushed.
- Report that Vercel routing is NOT VERIFIED until the maintainer's preview deploy.
