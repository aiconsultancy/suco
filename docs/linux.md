# Linux

Add the Linux first-party abilities:

```sh
suco add linux
```

Leave out `hosts` to use this computer. For SSH, give each host a `name` for the result and an
`address` or SSH alias. Package changes need root. Set `"sudo":true` if your account can use
`sudo -n sh` without a password. Package abilities support APT, DNF and APK. Service abilities
need systemd. Pacman and OpenRC are not supported.

## Check for updates

```sh
suco run read-linux-updates --input '{"hosts":[{"name":"server","address":"server"}]}'
```

APT and APK use the list of packages that is on the computer, and `indexAgeSeconds` says how old it is.
Run `apt update` or `apk update` first if it is too old. For APT, it is the time when the list came to
this computer, not the time of the repository. DNF can get a new list itself.

- `security` is true for an update that repairs a security problem. APT knows this from the name of the
  repository, such as `trixie-security`. DNF knows it from the advisories of the repository. It is null if
  nobody can say it, as on Alpine.
- The list also has updates that will not be installed: packages that are on hold, and pinned packages
  on Alpine.
- `more` is true if there are more than 100 updates.
- `rebootNeeded` comes from `/run/reboot-required` or from `dnf needs-restarting`. It is null on a system
  that has neither, such as Debian without `needrestart`, and Alpine.

## Install updates

```sh
suco run install-linux-updates --input '{"hosts":[{"name":"server","address":"server"}],"mode":"security","sudo":true}'
```

The ability gets a new list of packages first. `all` is a normal upgrade. `security` installs only updates
that repair a security problem, and what they need. It fails on Alpine, and with APT if there is no
repository for security updates, because nobody can say there which updates these are.

It never removes a package with APT, does not go to a new release of the distribution, and does not restart
the computer. APT keeps your own configuration files, waits up to 60 seconds for its lock, and does not
restart services through `needrestart`. A package itself can still restart its service, so choose a good time.

`changes` has up to 100 packages, with all versions that were there before and after. If the package manager
did not do all, `problem` has what it said and its exit code, and `changes` has what it did until then. After `connection lost`
or `time is up`, the work can go on there, so look at the host before you try again.

## Install missing packages

```sh
suco run ensure-linux-packages --input '{"packages":["rsync","curl"],"sudo":true}'
```

Give exact names, not patterns or versions. If a missing package has no installable version, the ability installs none. If all
are there, it changes nothing and `changed` is false.

## Set a service state

```sh
suco run ensure-linux-service --input '{"service":"nginx.service","enabled":true,"running":true,"sudo":true}'
```

Use the real name of the unit with `.service`. The ability refuses aliases and masked units.
`running` means the unit is active. `enabled` means that it starts with the computer, so the states
`enabled-runtime`, `static`, `indirect` and `generated` do not count as enabled. `matched` says if both settings match after the
call. If systemd refuses a change, `failed` has its error.

## Read failed services

```sh
suco run read-linux-failed-services --input '{"hosts":[{"name":"server","address":"server"}],"sudo":true}'
```

This gives up to 5 failed services of each host, and the last 20 lines of the log of each since the last start
of the computer, 4000 characters at most. `truncated` is true if the log has more. If `journalctl` fails,
`log` includes its exit code.

Suco hides the passwords, tokens and keys that it finds in the logs. [It cannot find all](write.md#hide-what-is-private-in-a-text),
so do not share the logs.
