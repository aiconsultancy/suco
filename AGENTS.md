# suco Agent Instructions

## Commands

`mise.toml` owns system tool pins (`bun`, `prek`, `gitleaks`, `arbitre`,
`shellcheck`) and task orchestration. `package.json` owns exact JS/TS package
pins and Bun scripts (running via `bun x --bun --no-install` so Node is not
required). `Makefile` is strictly a thin forwarding wrapper.

```sh
mise install
make deps
make check
make typecheck-tsc
make format
make hooks-install
make hooks
mise run effect-source
```

- On a brand-new greenfield checkout before `bun.lock` exists, run
  `mise exec -- bun install` once and track `bun.lock`; thereafter use
  `make deps` (`bun install --frozen-lockfile`).
- `make check` runs `effect-tsgo tsrs --noEmit` (for each
  `tsconfig*.json`), `effect-tsgo oxlint` (with `effecttsgo/*`, verified
  built-in Oxlint rules and `tools/oxlint/effect-af.ts`), `oxfmt --check`, and `bun test` (including
  `tests/architecture.test.ts` and `tests/effect-fence.test.ts`).
- `make typecheck-tsc` runs the fallback Go-native TypeScript 7 compiler.
- `mise run effect-source` clones `Effect-TS/effect` at the exact installed
  version into `.local/effect` (Git-ignored, read-only reference; never import).
- Never bypass hooks (`--no-verify`) or weaken type/lint/architecture rules to
  pass a gate.

## Packages

Each folder in `packages/` is a part of the framework. Each folder in `providers/` has the
abilities of one area. All of them have their own `package.json`, sources and tests.

| Folder             | What it has                                                               | What it can use       |
| ------------------ | ------------------------------------------------------------------------- | --------------------- |
| `packages/core`    | What an ability is, its runs, its state, the catalogue and shared indexes | Nothing               |
| `packages/local`   | Keeps runs and state on this computer, in SQLite                          | core                  |
| `packages/library` | Abilities in folders: loads, adds, trusts and shares them                 | core                  |
| `packages/alchemy` | Makes abilities a part of an Alchemy program                              | core                  |
| `packages/cli`     | The `suco` command and its MCP server. Only it puts all others together   | All                   |
| `providers/<name>` | The abilities of one area, and the client that they share                 | core, other providers |

- **Public names.** Import another package only by its name, such as `suco`, `suco/runs` or
  `suco/files`, as an ability of a user does. The root `package.json` lists the names in
  `exports`. Never use a path to another package, except in a test.
- **One source for the rules.** `tests/architecture-policy.json` says what can use what.
  `tools/architecture.ts` checks it, and also where files are and what each `package.json`
  declares. Change the policy only if the design changes, and not to pass the check.
- **Portable.** The packages in `portable` of the policy also run in a Cloudflare Worker, so
  they cannot use Bun or Node.
- **A provider** has an `index.ts` that exports each contract, each `Live`, the client and
  `provider`. With `clients`, only its own abilities get that client. The client is in
  `client/` and reads its own settings.
- **A new provider** also needs a `package.json`, a name in `exports` of the root
  `package.json` and a line in `packages/cli/src/providers.ts`. Then run `bun install`.
- **Dependencies.** Put a package from npm in the `package.json` that uses it and also in the
  root. `bun add` from a Git repository installs only what the root lists, and it cannot
  install a `workspace:` dependency, so the root has none.

## Abilities

An ability is a capability with a Schema for its input, output and errors. Use
this word in code and docs. Do not call it a skill: a skill is a `SKILL.md`
file.

- **Reuse first.** Before you write a script or a shell command, run
  `bun packages/cli/src/main.ts list <words>`. Use `show <name>` to read a contract and
  `run <name> --input '<json>'` to run it. `find-shared-abilities` finds those of other
  people. The user must agree before you add one.
- **Use the parts of Alchemy first.** Suco works with [Alchemy](https://alchemy.run) and
  does not copy it. Before you build something for the cloud, such as a schedule, an
  approval, a database or a durable workflow, look for it in Alchemy. `packages/alchemy` makes
  abilities a part of an Alchemy program. All that a Worker imports from Suco must load
  there: no `bun:` modules, and no random value, timer or request while a module loads.
  `tests/worker.test.ts` fails if it does not. People who use Suco only on their computer
  must not need `@alchemy.run/ai`.
- **Compose next.** If two or more abilities do the job together, add a
  composite. `providers/hosts/src/check-hosts` is the example.
- **Create last.** Scaffold with `create-ability` in the provider that it belongs to. Then
  export its contract and its `Live` from the `index.ts` of the provider, and add the `Live`
  to `provider` there. The catalogue works out the start order. A test fails if you do not
  register it.
- **One folder per ability.** `contract.ts` says what the ability does.
  `live.ts` holds its behaviour. In the same provider, import other abilities only by
  `contract.ts`. A test fails if you import another ability's `live.ts`.
- **Abilities of a user.** `packages/library` loads them from `~/.agents/abilities`. They
  import only what `modules` in `packages/cli/src/abilities.ts` lists. A problem with one of them must not stop
  Suco, and it must not replace an ability of Suco. `suco add` copies abilities there
  from a Git repository, and must never run their code or replace the work of the user.
  The name of such an ability starts with its owner, as in `laranja/say-hello`.
- **Abilities of a project.** They are in `.agents/abilities` of a project, and everybody
  who works on it can change them. So Suco runs only its own copy, which `suco trust`
  makes. No code of a project runs before that, also not to read a contract. In a
  project, use the `suco` command, and not `bun /path/to/suco/packages/cli/src/main.ts`. With `bun`,
  Bun runs what `bunfig.toml` of the project names before Suco starts.
- **Errors are part of the contract.** Declare each expected failure in
  `errors`. A composite also declares the sub-ability failures it passes on.
- **`uses` must match the code.** The typecheck fails if `live.ts` calls an
  ability that `uses` does not list, or if `uses` lists one it does not need. At
  run time an ability can reach only the abilities in its `uses`.
- **`effect` is a safety label.** Use `reads`, `writes` or `destroys`. A
  composite inherits the most severe label of the abilities it uses. Suco does
  not ask for approval: the calling agent's harness decides from the label.
- **Start time.** A plugin compiles Suco to a binary, which `packages/cli/src/binary.ts` finds by
  a hash of the sources. Without one, as in development, each command loads all modules
  that `packages/cli/src/boot.ts` imports, and that is most of its time. Import
  `@effect/platform-bun/BunServices`, not the package. Load what one command needs with
  `import()`, as `packages/cli/src/cli.ts` does for the MCP server.
- **State.** To remember something between calls, declare `state` in the contract
  and add `StateUnavailable` to `errors`. Only the ability's own handler gets it, as
  its second argument: `state.get` and `state.modify`. `watch-hosts` is the example.
  Do the slow work first and call `modify` last, because it locks the file. Do not
  store secrets, or a copy of what another system tracks. If you change the Schema
  of `state`, make sure that it still decodes what is stored.
- **Secrets.** Declare each key or password in `secrets` of the contract, with what it is,
  and add `SecretMissing` to `errors`. The handler gets it in its second argument. Do not
  read it in another way: Suco hides only declared secrets in results and errors. Do not
  write one to a log.
- **Kept results.** `keepResults: <count>` keeps the last results with their inputs, and
  `read-results` reads them. Use it if a later call has to compare. They are plain text on
  the disk, so do not use it for personal data.
- **History of agents.** `find-repeated-work` reads private history. Each word that it gives
  must come from the lists in its `steps.ts`. Add only names of public tools there.
- **State with rules or history.** Model it as a Domain aggregate in its own slice,
  as `packages/core/src/runs` does. For state of one process, use a `Ref` in `live.ts`.
  `packages/local` stores the result, and several processes can use the same file. So
  put each rule in the aggregate, decide inside the transaction, and keep nothing about
  it in memory.

## Effect 4 & Folder-Structure Rules

Read `node_modules/effect/AGENTS.md` and `.guides/effect/README.md` before
writing Effect code (and `CONTEXT.md` if present for ubiquitous domain terms).

- **Slices:** `packages/core` has one folder for each slice in `src/`. Each other package is
  one slice. A slice has only `index.ts`, `service.ts`, `errors.ts` and `schemas.ts`, and
  private files in `internal/`. The `client/` of a provider has the same rules. Only the
  files of `packages/cli` have no fixed names. In the same package, another slice can import only `index.ts` or `service.ts`. Never create folders
  such as `services/`, `schemas/`, `layers/` or `errors/`.
- **Services & Layers:** Define one `Context.Service` class per capability in
  its owner slice (`"suco/<slice>/<Name>"`) with `static readonly layer`
  (and `layerTest`), `R = never` methods, and `Ref` for in-memory state. Never
  use `AsyncLocalStorage`, manual `deps` bags, or module-level mutable state.
- **Single composition root & entrypoint:** Only `packages/cli` composes the Layers of
  other packages. In `packages/` and `providers/`, only `packages/cli/src/main.ts` (the
  `hostBridges` of the policy) and tests invoke `Effect.run*` or `Layer.launch`.
- **Boundaries & errors:** Decode every external input with Effect `Schema`
  (`Schema.decodeUnknownEffect`; no `as` casts or `JSON.parse`). Model expected
  failures with `Schema.TaggedError` and recover via `Effect.catchTag`. At outer
  fault barriers, prefer `Effect.catchCauseIf((cause) => !Cause.hasInterruptsOnly(cause), ...)`
  so fiber interruption is never swallowed. Use `effect/http` instead of raw
  `fetch()`, `Config` + `ConfigProvider` instead of `process.env`, and
  `Effect.acquireRelease` + `Scope` for every resource.
- **File size & complexity:** Keep source files `<= 500` lines (hard cap `1,000`
  non-blank lines), complexity `<= 15`, nesting depth `<= 3`.
- **Testing:** Use `bun:test` returning `Effect.runPromise(...)`, fresh Layers
  per test, `Layer.mock` for partial fakes, `TestClock` from `effect/testing`,
  and real temp SQLite/FS fixtures. Set `SUCO_DATA` to `memory` or a temporary
  directory, so that a test does not write in the user's run history. Test an
  ability that calls an outside API against an emulator of it, as
  `providers/linear/tests/linear.test.ts` does. An emulator can accept what the API
  refuses, so also check requests against the API's own schema. Zero
  `mock.module` and zero production test flags (`allow*ForTest`). Keep
  `tests/architecture.test.ts` and `tests/effect-fence.test.ts` green.

## Commits & Branches

- Use Conventional Commits (`type(scope)!: summary`), one logical change per
  commit. The commit-msg hook checks the title. Mark a breaking change with `!`
  and a `BREAKING CHANGE:` footer.
- Never commit to `main`. Work on a short-lived branch, such as
  `feat/share-abilities`.
- Install the hooks with `make hooks-install` before the first commit in a
  clone. Never use `--no-verify`. Review the staged diff before you commit.
- Keep changes small and merge them often. Aim for 600 changed lines or fewer,
  without tests, generated files and lockfiles. Aim for 400 or fewer for
  concurrency, access control, credentials or stored data. Split larger work
  into PRs that each leave `main` working.
- After a review has started, bring the branch up to date by merging `main` into
  it. Do not rebase, squash or amend it. The exception is a secret: remove it
  from the branch history, then review the branch again.

## Pull Request Reviews

Run an independent
[thermo-nuclear code quality review](.agents/skills/thermo-nuclear-code-quality-review/SKILL.md)
on each PR's final diff before merging. This policy authorises agents to run it
without a separate request.

- **Independent reviewer:** a different GitHub identity, or a fresh agent
  session under the same identity.
- **Attestation:** record in the PR the reviewed head commit (full SHA), the
  reviewer or session with its model, the findings, and how you resolved them.
- **Advisory reviews:** other reviews, including `CHANGES_REQUESTED`, never block
  a merge.
- **After an update from `main`:** if the diff changed, review again and record a
  new attestation. If it did not, confirm in the PR that the last one applies.
- **Documentation-only PRs** need no review. Record `N/A (documentation only)`.

## Merging

This repository uses trunk-based development with optimistic merging: small PRs
merge often, each on the strength of its own checks, and a break on `main` is
fixed forward. No merge queue tests a PR against the latest `main` first. We
accept a small chance that two merges race and turn `main` red as the price of
speed.

- **Green on its own.** A PR merges when its review attestation is recorded and
  **Quality checks** and **PR title** have passed for its current head. A failed,
  cancelled, pending or missing check has not passed. Do not update a branch only
  to run checks against the latest `main`, and do not wait for other PRs.
- **How.** Squash merge with
  `gh pr merge --squash --match-head-commit <full-sha>`. First confirm that the PR
  is not a draft and that `gh pr view --json mergeable` says `MERGEABLE`.
- **Red `main`.** **Quality checks** also run on `main` after each merge. A
  failure opens an issue with the `red-main` label, and the next green run closes
  it. The author of the latest merge fixes it first: fix forward with a small PR,
  or revert if there is no fix within about an hour. Other PRs keep merging,
  unless they touch the failing area. Never release from a red commit.
- **Rules of the repository.** Put changes to agent instructions, hooks,
  workflows and task runners in their own PR. A maintainer must read it before it
  merges.
