# Encrypted project property values — API and CLI v1

## Scope and trust

Opt-in client-side encryption of `properties.value` only. The API never receives the plaintext or secret key. Property names, tags, project/team membership, author, dates, key fingerprints and approximate value lengths remain visible. Existing project/item ACL and bearer scopes still apply. Possessing a key does not bypass API authorization; project access does not supply a decryption key.

No web UI, automatic member key distribution, identity registry, passphrase, Google/OTP recovery, escrow, forward secrecy or rollback protection is provided. The operator cannot recover lost secrets. This small-value implementation is not the attachment encryption plan and has not received an external security audit. It does not defend against malicious client code, a compromised local OS or stolen key files. AES-GCM authenticates the value and immutable property ID, not mutable names/tags/project membership or freshness; replay of an older valid value for the same ID is not detected.

## Local key and recovery

`properties keygen --file <new-path>` generates a random 256-bit AES key on the device. The strict JSON file is `{ "version": 1, "algorithm": "AES-256-GCM", "keyId": "<base64url SHA-256 of raw key>", "key": "<base64url raw 32-byte key>" }`. The fingerprint is an identifier, not authentication of the recipient or a password-derived secret.

Files are created exclusively with mode `0600` (new directories `0700`), never overwritten. Key reads reject non-regular files, symlinks, malformed/oversized files, mismatching fingerprints and, on POSIX, group/other permissions or a different owner. Windows users must protect their files with OS ACLs; POSIX modes do not provide that guarantee there. The raw key is intentionally available locally; this version does not integrate an OS keychain.

`properties key-export --encryption-key <working-path> --file <new-recovery-path>` creates an identical private copy. Both commands work offline without a configured server or login, and output only the path and fingerprint, never the key. Export is NOT a separate, revocable or one-time recovery secret: it is a full copy of the working key. Store it offline or in a trusted password manager, separately from the working device. To recover, supply that copy directly with `--encryption-key`, or securely copy it back to a working path with private permissions. Losing all copies makes the values permanently unreadable.

Manual sharing means securely transferring this secret file out of band. Anyone with that key can decrypt every value encrypted under it if they obtain the ciphertext; use separate keys for separate trust groups. Removing membership cannot revoke a retained key or downloaded plaintext/ciphertext. New keys protect new writes; old keys must be retained to read old values. A copied recovery file remains valid for old ciphertext even after key rotation. Never email, log, commit or upload a key file to Prismage.

## Envelope v1

The existing `value` text column stores:

```text
prismage:e2ee:1:<property-uuid>:<key-id>:<nonce>:<ciphertext-and-tag>
```

- UUID: canonical lowercase UUID, chosen by the client before encrypted creation.
- Key ID: SHA-256 of the raw 32-byte key, canonical unpadded base64url (43 characters).
- Nonce: fresh cryptographically random 12 bytes per write, canonical unpadded base64url (16 characters).
- Ciphertext: standard AES-256-GCM, 128-bit tag appended, canonical unpadded base64url.
- Additional authenticated data: UTF-8 `prismage:property-value:1:<property-uuid>:<key-id>`.

No custom cipher or streaming construction is needed: values are small and processed in memory using WebCrypto, shared by clients. Strict parsing is bounded by the existing 4000-character database cap. Noncanonical base64url, malformed lengths/UUIDs, extra components and unsupported versions fail closed. `prismage:e2ee:` is reserved, including unknown versions; it is never treated as plaintext. One nonempty UTF-8 value must fit the envelope: `PROPERTY_ENCRYPTED_MAX_BYTES` (currently 2898 bytes). Plaintext properties retain the original 1..4000-character contract. File input preserves all UTF-8 whitespace/newlines; empty and invalid UTF-8 files fail.

## API contract

Existing response DTOs are unchanged: `value` is the opaque envelope string. No columns, tables, migrations or production data conversions are introduced.

- `POST /api/projects/:id/properties`: `{ key, value, encrypted?: true, tags? }`. Envelopes require `encrypted: true`; plaintext must omit it. For encrypted creation the server uses the envelope UUID as the new row ID; an existing ID returns `409 CONFLICT`, never an upsert. Project write is required.
- `GET /api/properties/:id`: one property, same DTO as list; unreadable/missing returns `404 NOT_FOUND`. Supports read-scope bearer tokens; no admin bypass.
- `GET /api/projects/:id/properties`: unchanged shape and filters. Encrypted values are not searched; names and IDs remain searchable. Global search similarly excludes ciphertext matching/ranking and returns an empty value snippet for encrypted rows.
- `PATCH /api/properties/:id`: encrypted replacements require `encrypted: true` and an envelope ID matching the row, otherwise `400 VALIDATION_ERROR`. An encrypted row cannot be replaced with plaintext (`409 ENCRYPTED_VALUE_REQUIRED`). Plaintext-to-encrypted updates and metadata-only edits are supported under existing write ACL. The server validates structure, not cryptographic tags or possession of a key: a writer can still corrupt/delete a value.
- Existing move/delete operations retain their ACL/confirmation rules. UUID binding survives moves and renames. A move changes API visibility but never shares a key automatically.

The explicit request marker also prevents an updated CLI from silently writing unusable encrypted data through an older server: old strict request schemas reject the new field before insertion. Older clients can still list ciphertext as an opaque string; there is no decryption UI. An old web editor submitting an envelope without opt-in will fail validation, rather than silently downgrading it. API rollback to an old implementation loses encrypted-write guards and search behavior, so roll forward rather than treating an old server as encryption-aware.

## CLI usage

```sh
prismage properties keygen --file ~/.config/prismage/team-secrets.json
prismage properties key-export --encryption-key ~/.config/prismage/team-secrets.json --file /secure/offline/recovery.json
prismage properties create <project-id> --key api-token --encrypt --encryption-key ~/.config/prismage/team-secrets.json --value-file /secure/value.txt
prismage properties show <property-id> --decrypt --encryption-key ~/.config/prismage/team-secrets.json --json
prismage properties list <project-id> --decrypt --encryption-key ~/.config/prismage/team-secrets.json --json
prismage properties update <property-id> --encrypt --encryption-key ~/.config/prismage/team-secrets.json --value-file /secure/replacement.txt
```

The user prepares and protects the plaintext input file separately. Encrypted writes reject `--value` to avoid secrets in shell history/process arguments. `--value-file` accepts only a bounded regular UTF-8 file (not stdin or symlinks); it can also be used for ordinary plaintext properties. Input files are never deleted automatically.

Reads remain encrypted unless `--decrypt --encryption-key <path>` is explicitly supplied. Decryption intentionally prints plaintext to stdout, including in JSON: protect redirections, terminal scrollback, logs and agent transcripts. Successful JSON retains additive response fields but replaces the requested values locally. A wrong/missing key, modified/truncated ciphertext, unsupported version or record mismatch fails without partial stdout or plaintext fallback. A mixed-key list fails as a whole; filter by key/tag or use `show` with the right secret. `--q` remains server-side and cannot search decrypted content.

Local errors include `E2EE_INVALID_VALUE`, `E2EE_UNSUPPORTED`, `E2EE_WRONG_KEY`, `E2EE_DECRYPT_FAILED`; diagnostics never include the secret or plaintext. Recovery copies are usable with the same commands; no import API or upload of key material is necessary.

## Verification and rollout

Focused tests cover WebCrypto/OpenSSL interoperability, UTF-8 limits, fresh nonces, tampering, UUID binding, strict parsing, request opt-in, offline key creation/export/recovery, permissions/no-overwrite, ciphertext-only requests, explicit/all-or-nothing plaintext output, API CRUD/search/ACL/scope behavior and moves. Deployment requires reviewing those results. This is not an independently audited E2EE security claim.

CLI release: 0.11.0; package, lockfile and shared runtime version must match. The web CLI prebuild packages the matching tarball, help, guide and skill; the version-scoped update notice reappears after 0.10.0 dismissal. No UI encryption controls are introduced.
