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
- `mise run effect-source` runs the ability `fetch-effect-source`, which clones
  `Effect-TS/effect` at the exact installed version into `.local/effect` (Git-ignored,
  read-only reference; never import). Read the ability, then trust it once with
  `bun packages/cli/src/main.ts trust fetch-effect-source`.
- Never bypass hooks (`--no-verify`) or weaken type/lint/architecture rules to
  pass a gate.

## Packages

Each folder in `packages/` is a part of the framework. Each folder in `providers/` has the
abilities of one area. All of them have their own sources and tests, and one `package.json`.

**Read the rules of a task before you start it, also if you work in another folder:**

| Task                                                                                 | Rules                        |
| ------------------------------------------------------------------------------------ | ---------------------------- |
| Write or test an ability, also in `.agents/abilities`, or add a provider             | `providers/AGENTS.md`        |
| Change how Suco loads, adds, trusts or shares abilities, also in `packages/cli`      | `packages/library/AGENTS.md` |
| Change a slice of core, or how state and history are kept, also in `packages/local`  | `packages/core/AGENTS.md`    |
| Change what a Worker imports: `packages/alchemy` and all in `tsconfig.portable.json` | `packages/alchemy/AGENTS.md` |
| Change the command, its start or the MCP server                                      | `packages/cli/AGENTS.md`     |

| Folder               | What it has                                                               | What it can use       |
| -------------------- | ------------------------------------------------------------------------- | --------------------- |
| `packages/core`      | What an ability is, its runs, its state, the catalogue and shared indexes | Nothing               |
| `packages/local`     | Keeps runs and state on this computer, in SQLite                          | core                  |
| `packages/workflows` | Abilities from steps in a file, without code                              | core                  |
| `packages/library`   | Abilities in folders: loads, adds, trusts and shares them                 | core, workflows       |
| `packages/alchemy`   | Makes abilities a part of an Alchemy program                              | core                  |
| `packages/cli`       | The `suco` command and its MCP server. Only it puts all others together   | All                   |
| `providers/<name>`   | The built-in abilities of one area, and the client that they share        | core, other providers |
| `abilities/<name>`   | First-party abilities that people add with `suco add <name>`              | As those of a user    |

- **Public names.** Import another package only by its name, such as `suco`, `suco/runs` or
  `suco/files`, as an ability of a user does. The root `package.json` lists the names in
  `exports`. Never use a path to another package, except in a test.
- **One source for the rules.** `tests/architecture.test.ts` says what can use what, and where
  files are. Change that only if the design changes, and not to pass the check.
- **Portable.** The packages in `tsconfig.portable.json` also run in a Cloudflare Worker, so
  they cannot use Bun or Node.
- **Dependencies.** Suco is one npm package, so all packages from npm are in the one
  `package.json`.

## Abilities

An ability is a capability with a Schema for its input, output and errors. Use
this word in code and docs. Do not call it a skill: a skill is a `SKILL.md`
file.

- **Reuse first.** Before you write a script or a shell command, run
  `bun packages/cli/src/main.ts list <words>`. Use `show <name>` to read a contract and
  `run <name> --input '<json>'` to run it. `find-shared-abilities` finds those of other
  people. The user must agree before you add one.
- **The scripts of this repository are abilities**, in `.agents/abilities`. Write a new one
  so too, and not in a `scripts/` folder. Only the checks, the Git hooks and what starts Suco
  stay as they are, because they must also work when Suco does not.
- **Use the parts of Alchemy first.** Suco works with [Alchemy](https://alchemy.run) and
  does not copy it. Before you build something for the cloud, such as a schedule, an
  approval, a database or a durable workflow, look for it in Alchemy.
- **Then compose, and create last**, as `providers/AGENTS.md` says.
- **In a project, use the `suco` command**, and not
  `bun /path/to/suco/packages/cli/src/main.ts`. With `bun`, Bun runs what `bunfig.toml` of
  the project names before Suco starts.

## Effect 4 & Folder-Structure Rules

Read `node_modules/effect/AGENTS.md` and `.guides/effect/README.md` before
writing Effect code (and `CONTEXT.md` if present for ubiquitous domain terms).

- **Slices:** `packages/core` has one folder for each slice in `src/`. Each other package is
  one slice. A slice has only `index.ts`, `service.ts`, `errors.ts` and `schemas.ts`, and
  private files in `internal/`. The `client/` of a provider has the same rules. Only the
  files of `packages/cli` have no fixed names. In the same package, another slice can import only `index.ts` or `service.ts`. Never create folders
  such as `services/`, `schemas/`, `layers/` or `errors/`.
- **Services & Layers:** Define one `Context.Service` class per capability in
  its owner slice (the linter says which key) with `static readonly layer`
  (and `layerTest`), `R = never` methods, and `Ref` for in-memory state. Never
  use `AsyncLocalStorage`, manual `deps` bags, or module-level mutable state.
- **Single composition root & entrypoint:** Only `packages/cli` composes the Layers of
  other packages. In `packages/` and `providers/`, only `packages/cli/src/main.ts` (see
  `oxlint.config.ts`) and tests invoke `Effect.run*` or `Layer.launch`.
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
  directory, so that a test does not write in the user's run history. Zero
  `mock.module` and zero production test flags (`allow*ForTest`). Keep
  `tests/architecture.test.ts` and `tests/effect-fence.test.ts` green.

## Documentation

- The documentation is `README.md`, the pages in `docs/` and `examples/README.md`. The website
  comes from the same files. A new page goes in `docs/README.md`, which has the order of the pages.
- **Change the documentation in the PR that changes the behaviour.** Each fact is on one page only.
  Link to it from other pages.
- Write simple English: short sentences, active voice, and one word for one thing. Say what
  something does, and then why.
- A comment says what the code cannot say: why it is so, or what a caller must know. Name
  functions, files and abilities between backticks, so that a test can find those that are gone.

## Abilities of This Repository

Work on Suco with its own abilities, in `.agents/abilities`. Read one, trust it with
`bun packages/cli/src/main.ts trust <name>` after the user agrees, and use `run <name>`. You
need no yes for one that you wrote completely in this session, with all that it imports from
the project.

- `start-work` makes a branch in its own worktree, with the dependencies.
- `run-checks` gives only what is wrong in the typecheck, the lint and the tests.
- `check-docs` finds wrong links, commands and inputs in the Markdown files, and
  `check-comments` finds comments that name something that is gone.
- `check-pull-request` says what a PR waits for and what is missing.
- `merge-pull-request` waits for the checks, and merges if nothing is missing. It leaves
  releases and changes of the rules to a maintainer.

If you do the same steps a second time, make an ability of them, as small as it can be, and
use the ones that are there. `examples/` shows how. `find-repeated-work` finds such steps in
the history of agents.

## Commits & Branches

- Use Conventional Commits (`type(scope)!: summary`), one logical change per
  commit. The commit-msg hook checks the title. Mark a breaking change with `!`
  and a `BREAKING CHANGE:` footer.
- The title of a PR becomes a line of the changelog, so write it for the people who use Suco.
  Its type sets the next version: `fix`, `perf` and `revert` make a patch, `feat` a minor version. A
  breaking change makes a minor version before 1.0.0, and a major version after it.
- Do not change `version`, `CHANGELOG.md` or `.release-please-manifest.json`. release-please
  does this in its own PR. Only a maintainer merges that PR, because this makes a release.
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

## Evidence in Pull Requests

**Each PR shows what it changes, before and after**, in its section `## Evidence`, so that a
reviewer sees it without running anything. [Show what a change does](docs/evidence.md) says
which ability to use and what makes it good.

- **A command prints something else:** `compare-command-output`.
- **People see something else:** `make-review-card`, with pictures from `read-browser-page`.
- **The parts work together in another way:** one Mermaid diagram with what is new and what is gone.
- **Nobody sees a difference**, as after a change inside of a function: name the checks that
  ran and what they would have found. Do not make a picture only to have one.
- Take it from the head of the PR, and make it again if a later commit changes what it shows.
- This repository is public, and an uploaded picture stays. Use only made-up data, and look at
  each picture and each output before you upload it.

## Pull Request Reviews

**Before each push of a PR with code, the author does an Effect AF code review** of the whole
diff, with the skill
[`effect-af-code-quality-review`](https://github.com/withakay/agent-skills/tree/main/skills/effect-af-code-quality-review),
and fixes what it finds. In short: use what Effect has before you write your own, hide no
failure, keep no state in a module, and delete what is not needed. The independent reviewer
below uses the same skill.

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
  **Quality checks** and **PR title** have passed for its current head. A PR of
  release-please needs no attestation. A failed,
  cancelled, pending or missing check has not passed. Do not update a branch only
  to run checks against the latest `main`, and do not wait for other PRs.
- **How.** Use `merge-pull-request`, or squash merge with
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
