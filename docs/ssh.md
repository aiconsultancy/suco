# SSH

Suco does not have these abilities built in. Add them first:

```sh
suco add ssh
```

The set has three abilities. All of them use your `ssh`, with your keys and your `~/.ssh/config`. They
connect to the hosts that you name in `hosts` or `host`.

## Run a script

`run-on-hosts` runs a shell script on one or more hosts over SSH, and returns the exit code and the output of
each host. It works on 8 hosts at the same time, unless you set `atOnce`. A host that fails does not stop the others.

```sh
suco run run-on-hosts --input - <<'JSON'
{
  "hosts": [
    { "name": "web", "address": "192.0.2.10", "user": "admin" },
    { "name": "backup", "address": "backup-alias" }
  ],
  "script": "df -h /",
  "timeoutSeconds": 30
}
JSON
```

## Copy files

`copy-to-hosts` copies one to 20 files of this computer to absolute paths on one or more hosts, 5 MB in
all. It changes the servers, so its effect is `destroys`. It copies files only, not folders or symbolic
links. For a whole folder, use `rsync`.

```sh
suco run copy-to-hosts --input - <<'JSON'
{
  "hosts": [
    { "name": "web", "address": "192.0.2.10", "user": "admin" }
  ],
  "files": [
    { "source": "dist/app.conf", "destination": "/etc/app/app.conf", "mode": "0600" }
  ]
}
JSON
```

- The ability checks the files, their paths and the 5 MB limit before it connects. It refuses a path
  with a line break or a NUL. A source must be a normal file, or a link to one.
- `destination` is an absolute path, does not end with `/`, and is not `/`. Its folder must be there.
  The ability does not make folders. It changes nothing for a file when its destination is a folder or
  a symbolic link.
- Each file goes to a temporary file beside its name first, that only its owner can read. Then it gets its
  rights and its name. So no program ever sees a part of a file, and the temporary file always goes.
- `mode` sets the rights of the file, such as `"0600"`. Without it, a new file gets the rights of the
  file on this computer, and a file that is there keeps its own. If the content is the same but the
  rights are not, it sets the rights and says `written`.
- Without `replace`, a file on the server that has other content stays as it is, with the status `kept`.
  With `replace: true`, the ability replaces it. It never deletes a file.
- With `sudo`, a new file belongs to root, and a file that is there keeps its owner.
- `hosts` has the `files` of each host with their `status`: `written`, `unchanged`, `kept`, or `failed`
  with a `reason`. A file that fails does not stop the others.
- `failed` has the hosts that gave no answer. After `connection lost` or `time is up`, some files can be there
  already. Copy them again: those that are there are `unchanged` then.

## Wait for a host

`wait-for-host` waits until a host answers on SSH and can run a program, or until `timeoutSeconds` is up.
It is useful after a restart.

```sh
suco run wait-for-host --input '{"host":{"name":"web","address":"192.0.2.10","user":"admin"},"timeoutSeconds":120}'
```

Call it before the restart to get its `bootId`. After the restart, call it again and give that `bootId`
as `since`. Then it waits until the host answers with another boot id. Without `since`, it can answer
while the host is still going down.

`ok` is false if the time is up. Then `problem` says what was wrong at the last try, such as a connection or
a key that the host refused, or that it has not restarted. The boot id comes from
`/proc/sys/kernel/random/boot_id` on Linux and `kern.bootsessionuuid` on macOS.

## How it connects

- **It uses your `ssh`**, with your keys and your `~/.ssh/config`. It cannot ask you for a password, so
  a key with a password must be in an SSH agent.
- **It does not trust a new host by itself.** Set `acceptNewHostKey` to trust a host that this computer
  does not know. To accept only certain keys, set `hostKeys`.
- **`"sudo": true` runs the script as root**, with a `sudo` that needs no password. `copy-to-hosts` also
  has `sudo`, to write files as root.

## How to read the result

- `failed` has the names of the hosts whose script did not end with 0, or with a code in
  `okExitCodes`. In a [workflow](workflows.md), `matches: { failed: [] }` goes on only if all hosts are
  correct.
- `problem` says why it is not known how the script ended. After `not reached`, the script did not start. After
  `connection lost` or `time is up`, it can still run on the host. Your script must not end with 255, because
  `ssh` gives this code if it has no connection.
- After `timeoutSeconds`, Suco stops waiting. The default is 300. The script can continue on the host.

## Use it in your own ability

A script can do anything, so the effect of `run-on-hosts` is `destroys`. If your ability runs a script
that only reads, use `makeRunOnHost` from `suco/hosts`, which is built in, and write `effect: "reads"` in its contract.
To ask several servers the same, or this computer if there are none, use `makeAskHosts`, as the abilities of
[System](system.md) do.

## Without SSH

`ping-host`, `check-hosts` and `watch-hosts` are built in. They only look if a host answers a ping, and need no
access to it. See the [abilities catalogue](catalogue.md).
