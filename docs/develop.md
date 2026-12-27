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
| `make check`  | Runs the typecheck, the lint, the format check and all tests, side by side                                                                                                        |
| `make format` | Formats the code and the Markdown files                                                                                                                                           |
| `make e2e`    | Runs real servers and commands in random orders, with [tear](https://github.com/anomalyco/tear). If it finds a bug, it prints the shortest steps, and a command that repeats them |

The hook of a commit runs only the tests that your changes can break: those that use a set of abilities that you changed, and
those of the whole repository. After a change in `packages/` or `providers/`, it runs all. If exactly the same files passed
before, also before you staged them, it runs nothing. GitHub always runs all.

If the checks name files that are not in Git, stage them too, or the commit can fail on GitHub.

### If a test becomes slow

GitHub fails if the tests take too long, so that nobody finds out only after months. One slow run is only an anomaly, so it takes
two:

- **A file of tests** is over its limit, and it was so in one of the last 19 runs of `main`, or is so again when it runs alone.
- **All tests together** are over their limit, and were so in one of the last 19 runs of `main`.

This is the P95 of 20 runs, but a test that is fast again never fails.

Make the test faster. Most often it starts Suco too many times, or waits for real seconds. `runAbility` in
`tests/fixtures/run.ts` runs an ability in the process of the test, and its `speed` and `pauses` make the time go faster. If
the test really needs the time, change its limit in `tools/check/times.ts`, and say why in the pull request.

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

| Ability                    | What it does                                                            |
| -------------------------- | ----------------------------------------------------------------------- |
| `start-work`               | Makes a branch in its own worktree, with the dependencies               |
| `run-checks`               | Runs the checks, and returns only what is wrong                         |
| `check-docs`               | Finds wrong links, commands and inputs in the documentation             |
| `build-docs`, `check-site` | Build the website of the documentation in `dist/docs`, and check it     |
| `check-pull-request`       | Says what a pull request waits for, and what is missing                 |
| `merge-pull-request`       | Waits for the checks, and merges the pull request if nothing is missing |
| `build-package`            | Makes the npm package, in `dist/npm`. It does not publish it            |
| `build-binary`             | Makes the binary for this computer                                      |
| `fetch-effect-source`      | Gets the source of the Effect version that Suco uses                    |
| `read-traces`              | Reads the traces that a dashboard of Aspire has                         |
| `capture-page`             | Saves a picture of a web page                                           |

## Change the documentation

The documentation is in `README.md`, `docs/` and `examples/README.md`. `docs/README.md` has the order of the
pages, so add each new page there. Then check it:

```sh
suco trust check-docs
suco run check-docs
```

To see the website, build it, and start a web server in its folder:

```sh
suco trust build-docs check-site
suco run build-docs
suco run check-site --input '{"folder":"dist/docs"}'
```

`docs/theme/` has the template, the styles and the search of the website. The
[abilities catalogue](catalogue.md) gets its list from the contracts.

A test runs the same check. Another test runs each command of `examples/README.md`, and compares the result.
