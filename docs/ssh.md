# SSH

Suco does not have this ability built in. Add it first:

```sh
suco add ssh
```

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

## How it connects

- **It uses your `ssh`**, with your keys and your `~/.ssh/config`. It cannot ask you for a password, so
  a key with a password must be in an SSH agent.
- **It does not trust a new host by itself.** Set `acceptNewHostKey` to trust a host that this computer
  does not know. To accept only certain keys, set `hostKeys`.
- **`"sudo": true` runs the script as root**, with a `sudo` that needs no password.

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
