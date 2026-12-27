# GitHub

Suco does not have these abilities built in. Add them first:

```sh
suco add github
```

Two abilities cover multi-step GitHub tasks with `gh`:

| Ability                  | What it does                                                                                    |
| ------------------------ | ----------------------------------------------------------------------------------------------- |
| `ensure-github-issue`    | Finds an open issue by exact title (case insensitive), or creates it if none exists             |
| `wait-for-github-checks` | Polls pull request checks until they settle, a new commit arrives, or the time limit is reached |

For simple reads such as listing pull requests or inspecting failed runs, call `gh` directly (`gh pr list`, `gh run view <id> --log-failed`).

## What they need

Install [`gh`](https://cli.github.com) and sign in with `gh auth login`. Both abilities always talk to `github.com` (`GH_HOST=github.com`), even inside a repository with another remote.

## Examples

Ensure an open issue exists without creating duplicates:

```sh
suco run ensure-github-issue --input '{"repository":"aiconsultancy/suco","title":"Disk is full","body":"Observed on db-1"}'
```

Wait for pull request checks, requiring `Quality checks` to appear before passing:

```sh
suco run wait-for-github-checks --input '{"repository":"aiconsultancy/suco","number":82,"expected":["Quality checks"],"timeoutSeconds":300}'
```

## Notes

- `ensure-github-issue` lists the open issues and stops without writing if more than one has the title or if the repository has more than 1000. A closed issue does not count, and two calls at the same time can still create two issues.
- After `GithubFailed`, nothing has changed. After `GithubUncertain`, look on GitHub before you try again.
- `wait-for-github-checks` waits briefly before returning `no checks` when `expected` is omitted, stops with `new commit` if the pull request head changes, names a check of a workflow as `workflow / name`, and lists only checks that did not pass (including `skipped`, `neutral`, `waiting`, or failed checks). A check that a rule of the repository needs, but that has not started, can be missing in the answer. Name the checks that you need in `expected`. Do not use `passed` alone to decide if you merge.
