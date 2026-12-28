# State and kept results

An ability can remember something between calls in two ways:

- **State** is what the ability itself needs the next time, such as the last answer of each host.
- **Kept results** are what the ability returned, for a later session or another ability.

## See and clear the state

`watch-hosts` remembers the last answer of each host, so it returns only what changed:

```sh
suco run watch-hosts --input '{"hosts":["127.0.0.1"]}'
suco state watch-hosts           # show what it remembers here
suco state watch-hosts --clear   # forget it
```

Each project has its own state. A project is a Git repository with all its worktrees, or a folder that is
not in a repository. With local storage, if you move a project, its abilities start without state.

An ability can also share its state between all your projects. `suco show` and `suco state` then have
`"scope": "user"`.

## Give your ability a state

The contract says what the ability remembers. The handler gets the state as its second argument:

```ts
import { Effect, Schema } from "effect";
import { Ability, StateUnavailable } from "suco";

export class CountCalls extends Ability("count-calls", {
  description: "How often was this called?",
  effect: "reads",
  input: {},
  output: { calls: Schema.Int },
  errors: [StateUnavailable],
  // With `scope: "user"`, all your projects share it.
  state: { fields: { calls: Schema.Int }, initial: { calls: 0 } },
}) {}

export const CountCallsImplementation = CountCalls.implement(
  Effect.succeed((_, state) =>
    // It returns the output, and then the new state. `state.get` only reads.
    state.modify(({ calls }) => [{ calls: calls + 1 }, { calls: calls + 1 }]),
  ),
);
```

**`state.modify` can run your function again, so do nothing else in it.** Nothing locks the state while an ability works. If
another call changes it in the meantime, Suco calls your function again with the new state. Only this function runs again, not
the ability. Do the slow work first, and call `modify` last.

Make the new state from the one that your function gets, and not from an earlier `state.get`. Only then no change of another
call is lost.

If Suco cannot read or write the state, or if others change it 100 times in between, the ability fails with
`StateUnavailable`.

By default, state is plain text in the file `state.sqlite`, in the folder that
[`SUCO_DATA`](history.md#where-suco-keeps-the-history) sets. Only your user can read the file. Do not put
a secret in it.

## Back up local state

[Litestream](https://litestream.io/guides/file/) can back up `state.sqlite` while Suco runs.
The backup includes local state and kept results for all projects. Run history is in a separate
file. For concurrent writes from several computers, use [shared storage](#choose-remote-storage-for-a-project).

With Litestream 0.5.6 or later, set `data` to your local Suco folder and `replica` to a private
backup directory on another disk. Use an absolute path. Run this once, or omit `-once` to keep
replicating while the command runs:

```sh
data="$HOME/.local/state/suco"
replica="file:///mnt/backup/suco"
litestream replicate -once "$data/state.sqlite" "$replica"
```

Restore into a new directory. From the same project, check an ability you used before the backup.
Make sure the project uses local storage, since remote settings override `SUCO_DATA`.

```sh
check=$(mktemp -d)
litestream restore -o "$check/state.sqlite" "$replica"
SUCO_DATA="$check" suco state watch-hosts
```

## Kept results

To keep the last results of an ability, set `keepResults` in its contract:

```ts
export class WatchHosts extends Ability("watch-hosts", {
  // …
  keepResults: 20, // the last 20, for each project
}) {}
```

In a [workflow](workflows.md#the-parts-of-the-file), it is a line at the top of the file: `keepResults: 20`. The workflow can then
[look at its last result](workflows.md#the-last-result).

`read-results` returns the time, the input and the output of the last calls that did not fail:

```sh
suco run read-results --input '{"ability":"watch-hosts","limit":5}'
```

Another ability can call `read-results`, if it lists it in `uses`. `suco state watch-hosts` shows the state
and the results, and `--clear` removes both.

- **Results are plain text.** Suco hides the [declared secrets](secrets.md) in them, and
  nothing else. Do not keep results that have personal data.
- All kept results of one ability have at most 1.5 MB. Suco removes the oldest first, and does not keep a
  result that is larger than that.
- If Suco cannot keep a result, there is a warning in the log. The ability does not fail.

In [Alchemy](alchemy.md), state and results are in the database of your program.

## Share state in a bucket

To share state and kept results between computers, use a private S3 bucket or Azure Blob container.

For Azure, set `SUCO_STATE=azure://account/container/prefix` on each computer. Use an existing
container on `account.blob.core.windows.net`. Supply a short-lived, HTTPS-only container shared
access signature (SAS) with read and write permissions (`sr=c`, `sp=rw`). Set `AZURE_STORAGE_SAS_TOKEN`
in the environment to the encoded query string, with or without the leading `?`. Never put the SAS
in the address or project file. The SAS grants access to the whole container, not just the prefix.
If Azure returns HTTP 403, check the permissions and expiry. Suco does not create containers.
Do not include `api-version` in the SAS. Suco sets it separately from the signed version `sv`.

For S3, give Suco permission to read and write objects under a dedicated prefix. Set these variables
on each computer:

```sh
export SUCO_STATE=s3://my-bucket/suco
export AWS_REGION=us-east-1
```

Supply `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` in the environment. For temporary credentials,
also supply `AWS_SESSION_TOKEN`. For another S3 service, set `AWS_ENDPOINT_URL_S3` to its base URL,
without the bucket name. Suco uses `AWS_ENDPOINT_URL` if there is no service-specific URL.

Suco takes the project name from the Git remote `origin`. For example, `git@github.com:Owner/Shop.git`
and `https://github.com/owner/shop` both give `github.com/owner/shop`. Set `SUCO_PROJECT=shop` to
choose a name instead. Do this if you have no `origin`, use a local path or SSH alias, or need to
distinguish repositories that differ only in case. Everyone with the same bucket and prefix shares
user-scoped state across projects. Use separate prefixes for separate users.

Each ability has separate objects for its state and kept results. Suco checks conditional writes on a
`conditions` object before it writes data. It requires `If-None-Match: *` for creation and `If-Match`
with the last ETag for changes. On S3, without permission to list the bucket, even a read can create an empty
marker to check whether an object exists. Clearing state writes a marker instead of deleting the object.
Bucket versioning can retain older values. If a write gets no answer, check `suco state` before you try
again. The write might have succeeded.

History stays local. `SUCO_STATE` overrides `SUCO_DATA` for state and results, even in memory mode.
Suco does not copy existing data. Unset `SUCO_STATE` to use local storage again.

## Share state in Postgres

Set `SUCO_STATE=postgres`, use `--state postgres` or put `state: postgres` in `suco.yaml`.
Set `SUCO_STATE_POSTGRES_URL` only in the environment. Use a `postgres://` or `postgresql://`
URL with a user, password, host and database. Suco verifies the server certificate and host name
except on `127.0.0.1` and `::1`. Add `?sslmode=verify-full` to require TLS there too. No other
URL options are accepted. Approval covers the selector and project, not the database URL.

Use a dedicated Postgres 13 or later database. Suco creates `public.suco_cli_state` on first use.
The role needs permission to create the table and to read, insert, update and delete rows.
Everyone with access to the table can see all projects and user state. If a write loses its reply,
`suco state` shows only the current value. It cannot prove that Postgres rolled back the write.
Do not repeat the change unless you know it is safe to apply twice.

## Share state in Cloudflare D1

Set `SUCO_STATE` to `d1://<account-id>/<database-uuid>` for an existing database. Use lowercase
hex digits and include the hyphens in the UUID. Supply `CLOUDFLARE_API_TOKEN` only in the environment.
The token needs D1 edit access. The CLI uses `api.cloudflare.com` and creates `suco_cli_state` on
first access, even for a read. It does not share the Alchemy Worker table. History stays local.

Project names work as for S3. Each project has separate rows for state and kept results. User-scoped
state is shared across the database. Use separate databases for separate users. Keep each row below
the D1 limit of 2 MB, including keys. Cloudflare quotas and charges apply. Suco retries a change only
when D1 confirms that no row changed. If a request fails, check `suco state` before you try again.

## Choose remote storage for a project

At the root of the Git worktree, or in the current folder outside Git, use one file:
`suco.yaml` or `suco.json`. Do not use both. These are the only two keys, and each is optional:

```yaml
state: s3://my-bucket/suco
project: shop
```

Run `suco trust` without an ability name. Check the values before you approve them in your terminal.
Suco records the approved values on this computer. Approve changed values again before use.
On a build server with `CI` set, `suco trust` records them without a prompt unless an agent runs it.
Trusting an ability by name does not approve the settings.

For `run`, `code`, `mcp` and `state`, Suco chooses each value separately. The environment
(`SUCO_STATE`, `SUCO_PROJECT`) wins over flags (`--state`, `--project-name`), with a warning.
Flags win over the file. For example:

```sh
suco state watch-hosts --state s3://my-bucket/test --project-name sandbox
```

Only values Suco uses from the file need approval. Until then, state access fails instead of using
local storage. If an ability only keeps results, it still runs but warns that it could not keep the
result. `suco state` shows the source and destination. Keep credentials in the environment, never
in the file or storage address.
