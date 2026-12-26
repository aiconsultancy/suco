# Library

Abilities in folders: Suco loads, adds, trusts and shares them. Other people write their
code, so each rule here protects the user.

- **Abilities of a user.** This package loads them from `~/.agents/abilities`. Of all
  packages, they import only what `modules` in `packages/cli/src/abilities.ts` lists. A
  problem with one of them must not stop Suco, and it must not replace an ability of Suco.
  `suco add` copies abilities there from a Git repository, and must never run their code or
  replace the work of the user. If the repository has an owner, as on GitHub, the name
  starts with it, as in `laranja/say-hello`.
- **Abilities of a project.** They are in `.agents/abilities` of a project, and everybody
  who works on it can change them. When Suco loads them for use, it runs only its own copy,
  which `suco trust` makes, also to read a contract. If the ability or a folder that it
  imports has changed in the project, Suco leaves it out until the user trusts it again.
  Only `suco share` runs the files in the project, for the person who shares them.
  `suco add --project` copies abilities there. If they are from other people, only the user can
  trust them, and not an agent. A file `.origin.json` says where they are from.
- **Abilities of Suco to add.** They are in `abilities/` of this repository. `suco add <name>`
  copies them from the folder beside the sources of Suco, or from the tag of its version if it has
  no such folder, as the binary.
