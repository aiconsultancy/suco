# Servers over SSH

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
- A host with the `problem` `not reached` had the exit code 255. `ssh` gives this code if it cannot
  connect, so your script must not end with 255.
- After `timeoutSeconds`, Suco stops waiting. The default is 300. The script can continue on the host.

## Use it in your own ability

A script can do anything, so the effect of `run-on-hosts` is `destroys`. If your ability runs a script
that only reads, use `makeRunOnHost` from `suco/hosts`, and write `effect: "reads"` in its contract.

## Check hosts without SSH

| Ability       | What it does                                                               |
| ------------- | -------------------------------------------------------------------------- |
| `ping-host`   | Says if one host answers a ping                                            |
| `check-hosts` | Pings the hosts in a config file, and writes a report                      |
| `watch-hosts` | Pings hosts, and returns only [what changed since the last call](state.md) |
