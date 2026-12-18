# CLI distribution and safe diagnostics

Task: `9a916cba-0ae8-4f05-b9bc-7e8386e57e0d`.

## Confirmed diagnosis

The installed CLI and the tarball served by `prisma.terotero.it` still contained the old strict task schema and project-asset attachment commands. The current task DTO includes `projectName` and `tags`; both obsolete bundles rejected those keys before any file upload request. The current source and Vercel tarball accepted the same DTO. All bundles advertised version `0.1.0`, hiding the incompatibility from the version check.

The obsolete `--link` command called `POST /api/tasks/:id/assets`, a route intentionally removed with the task-owned-assets model. Reintroducing that endpoint is not part of this fix. Task-owned files and links use the existing project pathname/upload/completion or link-creation APIs with `taskId`; they appear in the task and the project's aggregate asset list.

## Changes

- Release CLI `0.1.1`, updating the shared version, package manifest and lockfile together. Packaging refuses a mismatch between the bundled runtime version and package manifest.
- Add a web `prebuild` hook that regenerates the CLI tarball even for `npm run build -w web`. The root build uses that hook instead of building the CLI twice. Update coordinator deployment instructions accordingly.
- Classify response-schema failures as `INVALID_RESPONSE` (exit 1), with matching-CLI installation guidance instead of generic `Request failed.`. With `--verbose`, include at most five issue codes and bounded paths containing only trusted task/profile schema field names. Unknown paths, response values, unexpected key names and custom validation messages are not echoed. JSON diagnostics expose the same safe details in `error.issues`.
- Keep HTTP contract errors and status-derived exit codes unchanged. Explain the retired `tasks attach --link` syntax directly instead of a generic unsupported-flag message.
- Add an HTTP tarball-installation smoke test without database/Blob dependencies, plus CLI attachment regressions for JPEG, Markdown and 40 MiB multipart MP4. Update version assertions to use the shared release constant.

## Verification

Executed by the coordinator:

- CLI suite: **113 passed**.
- Web suite: **235 passed**.
- Server suite: **488 passed**, using a newly created, isolated local `prismage_test_cli*` database. An initial hardcoded server-version assertion was corrected before the successful full rerun.
- Full workspace typecheck and lint on touched source files: passed.
- Formatting checks and `git diff --check`: passed.
- Root production build and `npm run test:cli:distribution`: passed. The latter exercises the web prebuild hook, installs the generated tarball over local HTTP into a temporary prefix, and tests current task DTO parsing, task-owned link creation, missing-file preflight, retired-flag guidance, safe human/JSON schema errors, and HTTP 404 handling.

JPG/Markdown/40 MiB MP4 upload tests use a mocked Blob SDK and verify MIME types, file sizes, multipart flags and task ownership in token/completion requests. Server tests exercise ownership, permissions and project aggregation with test fixtures. No actual file was uploaded to the remote database or production Blob store; real external-storage end-to-end uploads remain unverified. Upload MIME allowlists, the task-owned-assets data model, and migrations are unchanged.

## Deployment checks

After advancing the terotero worktree to the verified main commit, run `npm run build -w web`, restart its existing services, and check local/public health endpoints. Check that `/api/cli/version` and the downloaded CLI both report `0.1.1`, and compare the public tarball digest with the artifact produced by that worktree. Reinstall the local CLI from the published tarball without changing saved profiles or credentials. This release does not itself require a Vercel deployment or any database migration.
