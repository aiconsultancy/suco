# GitHub

Suco does not have these abilities built in. Add them first:

```sh
suco add github
```

Three abilities cover multi-step GitHub tasks with `gh`:

| Ability                     | What it does                                                                                    |
| --------------------------- | ----------------------------------------------------------------------------------------------- |
| `ensure-github-issue`       | Finds an open issue by exact title (case insensitive), or creates it if none exists             |
| `wait-for-github-checks`    | Polls pull request checks until they settle, a new commit arrives, or the time limit is reached |
| `add-pull-request-evidence` | Shows in the text of a pull request what is different, with pictures and Markdown               |

For simple reads such as listing pull requests or inspecting failed runs, call `gh` directly (`gh pr list`, `gh run view <id> --log-failed`).

## What they need

Install [`gh`](https://cli.github.com) and sign in with `gh auth login`. For pictures, `add-pull-request-evidence` needs `gh` 2.99 or newer, and you need write access to the repository. All abilities always talk to `github.com` (`GH_HOST=github.com`), even inside a repository with another remote.

## Examples

Ensure an open issue exists without creating duplicates:

```sh
suco run ensure-github-issue --input '{"repository":"aiconsultancy/suco","title":"Disk is full","body":"Observed on db-1"}'
```

Wait for pull request checks, requiring `Quality checks` to appear before passing:

```sh
suco run wait-for-github-checks --input '{"repository":"aiconsultancy/suco","number":82,"expected":["Quality checks"],"timeoutSeconds":300}'
```

## Show what is different in a pull request

`add-pull-request-evidence` puts pictures and Markdown into one section `Evidence` in the text of a pull request, so that a reviewer sees what is different without running anything:

```sh
suco run add-pull-request-evidence --input '{"repository":"aiconsultancy/suco","number":82,"commit":"1a2b3c4","items":[{"title":"The orders have an export","file":"card.png"},{"title":"The checks","markdown":"`bun test`: 42 tests pass"}]}'
```

**Look at each picture and text first.** Everything in a public repository is public, and an uploaded picture stays, also if you delete it from the text. Use only made-up data: no real people, hosts, accounts or tokens. `isPublic` in the answer says if the repository is public.

- Each item has a `title` and `markdown`, a `file` or both. The `markdown` of `compare-command-output` ([Git](git.md)) and the `file` of `make-review-card` fit without a change. The `title` is also the text for somebody who cannot see the picture.
- **`commit` is what the evidence shows.** If the pull request has a newer one, nothing changes. So push first, and then make the evidence.
- The next call replaces the section, and leaves the rest of the text as it is. The section is between two comments, `<!-- suco-evidence … -->` and `<!-- /suco-evidence … -->`, so leave these where they are. If one of them is missing, the ability changes nothing.
- The same call again uploads nothing and answers `changed: false`. If something is different, it uploads all pictures again.
- **After `GithubUncertain`, the reason says what is there now.** If one of several pictures did not come through, `gh` saves the text with the others. The same call repairs it.
- A block of code or a comment without an end would hide what comes after it, so it is an error.
- Put the output of a program into a block of code. Outside of one, and in a title, `@name` tells somebody, and `Fixes #12` closes an issue when the pull request merges.
- If somebody else changes the text at the same moment, that change is lost.

GitHub draws a `mermaid` block. Show in one diagram what is new in green and what is gone in red:

````markdown
```mermaid
flowchart LR
  Client --> API
  API --> Cache[Cache, new]
  API -.-> Old[Old database, gone]
  style Cache fill:#dafbe1,stroke:#1a7f37
  style Old fill:#ffebe9,stroke:#cf222e,stroke-dasharray: 5 5
```
````

## Notes

- `ensure-github-issue` checks open issues. Set `includeClosed: true` to count closed issues too, without reopening them.
  It stops without writing if more than one has the title or the list has more than 1000 issues. Two calls at the same time can still create two issues.
- After `GithubFailed`, nothing has changed. After `GithubUncertain`, look on GitHub before you try again.
- `wait-for-github-checks` waits briefly before returning `no checks` when `expected` is omitted, stops with `new commit` if the pull request head changes, names a check of a workflow as `workflow / name`, and lists only checks that did not pass (including `skipped`, `neutral`, `waiting`, or failed checks). A check that a rule of the repository needs, but that has not started, can be missing in the answer. Name the checks that you need in `expected`. Do not use `passed` alone to decide if you merge.
