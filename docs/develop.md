# Develop Suco

## Set up a checkout

You need [mise](https://mise.jdx.dev), which installs Bun and the other tools:

```sh
mise install
make deps
make hooks-install    # the Git hooks
bun link              # `suco` now runs this checkout
```

[AGENTS.md](../AGENTS.md) has the rules of the repository, for people and for agents: where code goes, how to
write it, and how a pull request is reviewed and merged.

## Run the checks

| Command       | What it does                                                                                                                                                                      |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `make check`  | Runs the typecheck, the lint, the format check and the tests                                                                                                                      |
| `make format` | Formats the code and the Markdown files                                                                                                                                           |
| `make e2e`    | Runs real servers and commands in random orders, with [tear](https://github.com/anomalyco/tear). If it finds a bug, it prints the shortest steps, and a command that repeats them |

## Add an ability to Suco

```sh
suco run create-ability --input \
  '{"repository":".","provider":"hosts","name":"read-dns","description":"Look up the DNS records of a host."}'
```

This writes the contract, the behaviour and a test, and prints the next steps. `providers/AGENTS.md` has the
rules, and `providers/hosts/src/check-hosts` is an example of a composite.

## The abilities of this repository

The scripts of this repository are abilities, in `.agents/abilities`. Read one, and [trust](trust.md) it before
you run it:

| Ability                    | What it does                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `start-work`               | Makes a branch in its own worktree, with the dependencies                                                                             |
| `run-checks`               | Runs the checks, and returns only what is wrong                                                                                       |
| `check-docs`               | Finds wrong links, commands and inputs in the documentation                                                                           |
| `build-site`, `check-site` | Build and check the old landing page in `site/`. The page has a label for each ability, so build it again after you change a contract |
| `check-pull-request`       | Says what a pull request waits for, and what is missing                                                                               |
| `merge-pull-request`       | Waits for the checks, and merges the pull request if nothing is missing                                                               |
| `build-package`            | Makes the npm package, in `dist/npm`. It does not publish it                                                                          |
| `build-binary`             | Makes the binary for this computer                                                                                                    |
| `fetch-effect-source`      | Gets the source of the Effect version that Suco uses                                                                                  |
| `read-traces`              | Reads the traces that a dashboard of Aspire has                                                                                       |
| `capture-page`             | Saves a picture of a web page                                                                                                         |

## Change the documentation

The documentation is in `README.md`, `docs/` and `examples/README.md`. `docs/README.md` has the order of the
pages, so add each new page there. Then check it:

```sh
suco trust check-docs
suco run check-docs
```

A test runs the same check. Another test runs each command of `examples/README.md`, and compares the result.
