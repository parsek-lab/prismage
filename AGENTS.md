# Prismage

Project-centric SPA for a software team (and non-dev roles). Node backend, React frontend, deployed on Vercel.

## Language

- Code comments, documentation, UI labels and user-facing messages MUST be written in English.
- Chat with the maintainer may be in Italian; nothing Italian goes into the repository.

## Stack

- Frontend: React + TypeScript (SPA), Tailwind, shadcn/ui. Backend: Node.js + TypeScript (Vercel Functions). Hosting: Vercel.
- Database: Postgres (Neon) with Drizzle. Files: Vercel Blob (private store). Auth: Google SSO.
- See `docs/PLAN.md` for the roadmap and decisions, `docs/specs/` for task specs.

## Internationalization

- The UI must be translatable: never hardcode user-facing strings in components; use `react-i18next` keys.
- English is the source locale. Other-language locale files under the i18n folder are the only place non-English text may appear.

## Frontend

- When possible and useful, prefer UI components from shadcn/ui instead of creating custom markup and styles from scratch.
- Reuse existing shadcn components in the project. If a necessary shadcn component is not yet present, add it following shadcn conventions (Radix + Tailwind + `cn`), keeping it consistent with those already in use.
- Use custom solutions only when shadcn does not cover the use case or is not suitable.

## Conventions

- Keep changes minimal; no speculative abstractions.
- Keep the CLI aligned with the existing API and shared contracts. Any API capability or contract change must include the matching CLI command/flags, focused tests, help and versioned/distributed skill/docs updates in the same change, or document an explicit exception (for example cookie-only browser authentication/token management). Inspect existing routes and CLI coverage first; never invent endpoints or duplicate functionality. Preserve authentication, server-side ACL/scope enforcement, JSON/error compatibility and destructive confirmations. Coordinate `cli/package.json`, the lockfile CLI version and `shared/src/cli.ts` when changing the released CLI version.
- Every change to the distributed CLI (commands, behavior, shared runtime contracts, packaging or bundled documentation/skills, including `cli/guide/`, `docs/cli/` and `skills/prismage-cli/`) MUST increment its version in the same change, including compatible additions and fixes. Keep `cli/package.json`, `packages.cli.version` in `package-lock.json` and `CLI_VERSION` in `shared/src/cli.ts` identical; use an appropriate semantic-version increment and never republish changed CLI contents under an existing version. Reactivate the web-app CLI update notice for the new release: its dismissal key must remain version-scoped, so dismissing an older release cannot hide the new notice. Verify this with a regression test using the immediately previous released version. Rebuild through `npm run build -w web` (including its CLI prebuild), verify the downloadable tarball/version and notice, and update any release/version references before publishing.
- Access control is enforced server-side only; the UI never protects anything.
- Secrets live in environment variables, never in the repository.
