# Nix

Suco does not have these abilities built in. Add them first:

```sh
suco add nix
```

| Ability                | What it does                                                      |
| ---------------------- | ----------------------------------------------------------------- |
| `find-nix-packages`    | Finds packages in nixpkgs, with their version and their attribute |
| `read-nixos-systems`   | Says what NixOS computers run, and which services failed          |
| `compare-nixos-system` | Builds a new configuration, and says what it would change         |

The first one needs [`nix`](https://nixos.org/download/) on this computer. The others need only NixOS on the
computer that they ask. You do not have to turn on `nix-command` or `flakes`: the abilities do that for one call,
and never change your configuration. They also never accept the settings that a flake asks for, such as another
binary cache.

## Find a package

```sh
suco run find-nix-packages --input '{"words":["json","processor"]}'
```

```json
{
  "nixpkgs": "26.11.20261223.a70507a",
  "packages": [
    {
      "attribute": "jq",
      "version": "1.8.2",
      "description": "Lightweight and flexible command-line JSON processor",
      "program": "jq",
      "refused": []
    }
  ],
  "more": false
}
```

Write the `attribute` after `pkgs.` in a configuration, or after `nixpkgs#` for the command `nix`.

- **The version depends on nixpkgs.** Without `nixpkgs`, it is the one in your
  [registry](https://nix.dev/manual/nix/latest/command-ref/new-cli/nix3-registry), which your command `nix` uses too.
  You can also give a branch of the repository `NixOS/nixpkgs`, such as `"nixpkgs": "nixos-26.11"`. A flake can have an
  older commit of that branch in its `flake.lock`, and so an older version of the package.
- **It does not find all that `nix search` finds.** It looks in all names, but only in the descriptions that are in
  the folder `pkgs/by-name` of nixpkgs. So it needs some seconds and little memory, where `nix search` can need
  minutes and more than 4 GB. If you find nothing, a package can still have your words in its
  description. Then try a part of the name.
- **Packages of a language or a program are in a set.** Give its name, such as `"set": "python3Packages"`. There, the
  ability looks only in the names. If no name fits, that is an error, because a description can still fit.
- `refused` says why Nix does not build the package, for example because it is `unfree`. Your configuration can
  allow it.
- **Null is what Nix could not evaluate**, and an empty text is what the package does not have. A package that Nix
  cannot evaluate at all is not in the list, as with the old name of a package that has a new one.

## See what computers run

`hosts` has the same fields as in [SSH](ssh.md#how-it-connects). Without it, you ask this computer:

```sh
suco run read-nixos-systems --input '{"hosts":[{"name":"web","address":"web.example"}]}'
```

- `running` is the system that the computer uses now. `revision` is the commit of its configuration, or null if the
  configuration does not say it.
- `profile` is the generation that NixOS chose last. The next start usually has it too. But the boot loader can have
  another one, for example if somebody chose it in the boot menu, or if `/boot` was full. The ability does not look
  at the boot loader.
- `needsRestart` is true if the kernel, its modules, its parameters or the initrd of `profile` are not those of the last
  start. It is `null` if one of them is not there, as in some containers.
- `failedUnits` also has services that systemd starts again and again.

## See what a new configuration would change

```sh
suco run compare-nixos-system --input - <<'JSON'
{
  "hosts": [{ "name": "web", "address": "web.example" }],
  "flake": "github:me/config#web"
}
JSON
```

- **Use it only with a source that you trust.** To evaluate and to build a flake runs its code on that computer.
  NixOS builds in a sandbox, unless somebody has turned the sandbox off. The ability uses no
  `sudo`, so do not log in as root for it.
- **The computer itself reads the flake.** So `flake` is a path there or an address, and not a path on your computer.
  Without it, the computer builds what is in `/etc/nixos`.
- **The address cannot have a user, a password or a token**, because other users of the computer can see it. Put the
  user of a Git server in the `~/.ssh/config` of the computer, and a token in the `access-tokens` of its `nix.conf`.
- **It fills the Nix store** of the computer until the next garbage collection. This also deletes what you have built
  and not activated.
- `packages` has each package with another version.
- `units` compares `/etc/systemd/system`. A unit is in `changed` if its text or what its link leads to is different, and a
  folder such as `multi-user.target.wants` if other units start together. It does not compare the units of users in
  `/etc/systemd/user`, or other files in `/etc`.

**If a build fails, the host is in `failed` with the end of the log.** A build can print a secret, so look at the
reason before you share it.

## Activate it

These abilities do not activate a system, because a wrong one can cut the computer off from the network, or not
start. **Nobody has tried the commands in this section on a real NixOS computer yet.** They come from the manual of
NixOS. Have another way to the computer than the network, such as its console.

First try the `path` in `built`. Run this on the computer:

```sh
sudo /nix/store/3d4h6gkbx8kddpzxxgzgm8m0zligy5xf-nixos-system-web-26.11.20261223.a70507a/bin/switch-to-configuration test
```

`test` leaves the choice for the next start alone, so a restart brings back the system that would have started before.
But it does not undo what services did with their data.

If all is well, choose it for the next start too:

```sh
system=/nix/store/3d4h6gkbx8kddpzxxgzgm8m0zligy5xf-nixos-system-web-26.11.20261223.a70507a
sudo nix-env --profile /nix/var/nix/profiles/system --set "$system" &&
  sudo "$system/bin/switch-to-configuration" switch
```

**A `switch` can fail after it has changed the boot loader.** Then the next start can have the new system, also if the
old one still runs. So look at what it printed before you restart the computer.

To go back, give the exact `number` of a generation, which `read-nixos-systems` says:

```sh
sudo nix-env --profile /nix/var/nix/profiles/system --switch-generation 41 &&
  sudo /nix/var/nix/profiles/system/bin/switch-to-configuration switch
```

You can also do this with `run-on-hosts` of [SSH](ssh.md). Then start it as a unit of systemd, so that the end of the
connection does not stop it halfway:

```sh
suco run run-on-hosts --input - <<'JSON'
{
  "hosts": [{ "name": "web", "address": "web.example" }],
  "sudo": true,
  "script": "systemd-run --wait --collect --unit=activate-nixos /nix/store/3d4h6gkbx8kddpzxxgzgm8m0zligy5xf-nixos-system-web-26.11.20261223.a70507a/bin/switch-to-configuration test"
}
JSON
```

What it printed is then in `journalctl --unit=activate-nixos`. After that, `read-nixos-systems` says what runs, and
which services failed.
