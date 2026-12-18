# CLI sign-in for agents and service accounts

This guide is repository documentation only. It is not served at `/cli` and is
not packaged with the distributed CLI; the web page at `/cli` shows the short
version. General installation, human login and account operations stay in
[INSTALL.md](INSTALL.md).

Automation should sign in with its **own** service identity, never with a
person's token. A service identity is an ordinary `users` row that authenticates
with a `pmg_…` bearer token only: it has no Google sign-in, no password and no
browser session. It cannot use the browser-only token-management endpoints.
Bearer logout can revoke its current token, but an agent must not run logout
without the operator's explicit authorization.

## Who does what

| Step | Operator (a person with an admin account) | Agent (the automation) |
| --- | --- | --- |
| Identity | Creates the service identity and assigns its project teams in **Users** | Uses the identity it was given |
| Token | Issues a token for that identity in **Users**, choosing scope and lifetime, and reveals it once | Never creates, requests or copies a token |
| Sign-in | Runs the login command and enters the token at the hidden prompt | Reuses the configured profile |
| Approval | Nothing to approve: service identities cannot use device login | Never runs login, logout or approval |

Administrators see service identities in **Users** with an `Agent` badge; the
token dialog of that row issues and revokes the identity's tokens. Team
membership is the only source of project access: the identity reaches a project
only through a team an administrator assigned, at `read` or `write`.

## Operator setup

1. In **Users**, create the service identity if it does not exist yet, then
   assign the project teams it needs (`write` only if the agent must change
   data).
2. Open that identity's tokens, create one token with the narrowest scope and
   the shortest lifetime the job tolerates, and copy it immediately: it is shown
   once.
3. Install the CLI from this instance if needed
   (`npm install -g <APP_URL>/cli/prismage-cli.tgz`, see
   [INSTALL.md](INSTALL.md)).
4. Run the login on the machine that will run the agent:

   ```sh
   prismage --profile agent login --url <APP_URL> --with-token
   ```

   `--with-token` takes **no** token argument. Paste the token at the
   non-echoing `Token:` prompt; it is read from stdin when the input is piped.
5. Verify the identity, then hand the profile over to the agent:

   ```sh
   prismage --profile agent whoami --json
   ```

   `whoami` queries the server using the named profile without changing its
   configuration. Compare the exact returned user `id` and email with the
   service identity the administrator assigned; the name alone is not unique.
   Its generated email has the form `service-<id>@agents.invalid`, but a suffix
   alone is not proof of identity kind. `/api/auth/me` carries no `isService`
   field, so confirm the Agent badge in Users during operator setup.

The profile name is arbitrary: `agent` above is only an example. Choose any
name, use it in every command, and tell the agent that exact name; it is how
the agent selects the saved sign-in. Hand over a plain-language request that
names the profile, for example: "Use the Prismage CLI with profile agent to
tell me about its next todo task."

On a headless machine the token can come from an operator-provided private
file instead of the prompt. Keep the file private before writing any secret
into it (POSIX directory mode 0700 and file mode 0600; appropriate OS ACLs on
Windows), not only after it has contained a token. For an existing private file:

```sh
chmod 600 token.txt
prismage --profile agent login --url <APP_URL> --with-token < token.txt
```

Then delete `token.txt`. A token must never appear as a command argument, in a
URL, in shell history, in a repository, in a note or in a chat message.

Use a dedicated profile name such as `agent`. Do not silently switch the global
active profile (`prismage config use`): every call names it explicitly, so a
human session on the same machine keeps working. `PRISMAGE_URL` and
`PRISMAGE_TOKEN` environment overrides take precedence over profile settings;
the operator must check for conflicting overrides without printing token values.

## Agent use

```sh
prismage --profile agent whoami --json
prismage --profile agent projects list --json
prismage --profile agent tasks list --project <project-id> --statuses todo,doing --json
```

Read the task and project IDs you were given; do not widen the search to find
data you cannot read. If a command fails, report the error; do not retry with a
different profile, a borrowed session, a copied browser cookie or the
operator's personal token.

## Scope, permissions and expiry

- **Read scope** allows `GET`/`HEAD` only. It is the default choice.
- **Write scope** allows only what the identity's existing team permissions
  already allow, plus the same server-side ACL as the web app. It grants no
  bypass: a token never unlocks a project, task or note the identity cannot
  read.
- Prefer the least privilege: read scope unless the task must write, and the
  smallest team levels that still work.
- Tokens cannot be refreshed. A token expires (1–365 days, 90 by default) or
  can be revoked at any time; both mean a new token must be issued by an
  administrator. Re-enabling a disabled identity does not restore old tokens.
- Disabling the identity revokes its tokens immediately.

## Handling failures

| Symptom | Meaning | Action |
| --- | --- | --- |
| Exit `3` / `401` | Token expired, revoked or the identity is disabled | Stop; ask the operator to check identity status and replace credentials as needed. A new token does not enable a disabled account; never retry with another identity |
| Exit `4` / `403` | Read scope used for a write, or the identity lacks the permission | Stop and report which project or action was denied |
| Exit `5` / `404` | No access, or the object does not exist | Report it; do not probe other projects |
| Exit `6` / `409`, `400` | Validation or conflict | Report the API error code; do not mutate data to work around it |
| Exit `1` with `INVALID_RESPONSE` | The CLI does not match the server | Reinstall the CLI from the instance's `/cli/prismage-cli.tgz` |

No fallback exists by design: the CLI does not borrow browser cookies, does not
fall back to a human profile and never prints tokens. Device login and
approval remain browser-only and are unavailable to service identities.
