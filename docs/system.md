# System

Suco does not have these abilities built in. Add them first:

```sh
suco add system
```

These abilities only read. They work on Linux and macOS, on this computer or on servers over SSH.

| Ability             | What it says                                                                     |
| ------------------- | -------------------------------------------------------------------------------- |
| `read-system-usage` | How full the disks and the memory are, how busy the CPUs are, and the last start |
| `find-processes`    | Which programs run, with the ones first that use the most CPU or memory          |
| `read-open-ports`   | Which TCP ports are open for connections, and which program has each             |

## Ask this computer

```sh
suco run read-system-usage --input '{}'
suco run find-processes --input '{"order":"memory","limit":5}'
suco run read-open-ports --input '{"sudo":true}'
```

- `read-system-usage` leaves out disks that are only in memory. A disk that is in more than one place, as with
  Btrfs, is in the list one time. If a network share does not answer, only the disks of the computer itself are in
  the list, and `sharesMissing` says so.
- `find-processes` does not give the arguments of a program, because they can have passwords. Set `arguments` if
  you need them.
- `read-open-ports` knows only your own programs. With `sudo`, it knows those of all users. That `sudo` must need no
  password.

Linux needs the packages `procps` and `iproute2` for the programs and the ports. A small system such as Alpine does
not have them at first, and the answer then says what is missing.

## Ask servers

`hosts` has the same fields as in [SSH](ssh.md#how-it-connects). All servers are asked at the same time:

```sh
suco run read-system-usage --input - <<'JSON'
{
  "hosts": [
    { "name": "web", "address": "192.0.2.10", "user": "admin" },
    { "name": "backup", "address": "backup-alias" }
  ]
}
JSON
```

`failed` has the servers that gave no answer, with the reason. They do not stop the others.

## Find what is nearly full

With the tool [`code`](code.md), an agent gets only the disks that matter:

```js
const { systems } = await tools["read-system-usage"]({ hosts });
return systems.flatMap(({ name, disks }) =>
  disks
    .filter(({ usedPercent }) => usedPercent > 85)
    .map((disk) => ({ name, ...disk })),
);
```
