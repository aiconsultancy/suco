# Git

Suco does not have these abilities built in. Add them first:

```sh
suco add git
```

These abilities read Git repositories. They change no file, branch or setting, not the index, and
they do not use the network. `merge-tree` writes some objects that nobody uses into the repository,
which Git removes later. They clear the Git variables that a hook sets, so they always read the
folder that you name.
Each `git` call has options that stop a repository from running a program through its settings.
Filters of a repository can still run on a changed file, so use these abilities for folders with your
own repositories.

## Find what would be lost

`read-git-repositories` finds every Git repository below a folder and reports the branch, uncommitted
changes, commits ahead of the upstream, stashes, and the age of the last commit.

```sh
suco run read-git-repositories --input '{"folder":".","maxDepth":3,"maxRepositories":50}'
```

- `maxDepth` and `maxRepositories` limit the search and the result. `more` says if there are more
  repositories than it gives.
- `branch` is null when HEAD is detached. `unpushed` is the number of commits ahead of the upstream,
  or null without an upstream. `lastCommitDaysAgo` is null without a commit.
- It finds a bare repository and does not search inside it. It also finds linked worktrees and
  submodules.
- `unreadable` has each repository or folder that it could not read, with the reason. The ability goes on
  with the others.

## Find branches that are already in the main branch

`find-merged-branches` lists local branches whose work is already in the main branch. It gives the
command to delete each branch, with `--` before its name. It deletes nothing.

```sh
suco run find-merged-branches --input '{"folder":"."}'
```

- `main` is the name of the main branch. Without it, the ability uses `main`, or `master` if there is no
  `main`.
- A branch is `merged` when the main branch has its commits. It is `squash` when a merge now would
  change nothing. This needs Git 2.38. With an older Git, only branches whose commits the main branch
  has are found, and `note` says so.
- `commit` is the commit at the tip of the branch. To bring a deleted branch back, run
  `git branch <name> <commit>`.
- A branch that is checked out here or in a linked worktree is left out.
- A branch with only a whitespace change, a cherry-pick that was reverted, an empty commit, an orphan
  branch, and a branch that went on after its squash are not merged branches.
