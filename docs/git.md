# Git

Suco does not have these abilities built in. Add them first:

```sh
suco add git
```

The first two abilities read Git repositories. They change no file, branch or setting, not the index, and
they do not use the network. `merge-tree` writes some objects that nobody uses into the repository,
which Git removes later. All abilities here clear the Git variables that a hook sets, so they always use the
folder that you name.
Each `git` call of these abilities has options that stop a repository from running a program through its settings.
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

## Show what is different, before and after

`compare-command-output` runs one command two times: at an older commit, and in the folder as it is now. It gives
Markdown for a pull request, so that a reviewer sees the difference without running anything:

```sh
suco run compare-command-output --input '{"base":"origin/main","setup":["bun","install"],"command":["bun","run","report"]}'
```

````md
- Before: 1f5131471aa8, exit code 0
- After: 3fe2680895fd, exit code 0

```diff
# Before, first: bun install
$ bun run report
@@ -1 +1 @@
-Total: 3
+Total: 4
```
````

- **`base`** is a branch, a tag or a commit. "Before" is the commit where your work left it, as in a pull request. If it is
  not set, it is `main`. With `HEAD`, you see what your changes do that are not committed.
- **`isSame: true`** says that the output and the exit code are the same, and the Markdown says so too. Then this is no evidence.
- **A command that fails is a result**, and not an error. If a program or a folder was not there before, you see that.
- **`ignore`** is a regular expression for what is different each time, such as `[0-9.]+ms`. Each hit becomes `…` on both
  sides, and the Markdown shows the pattern. Without it, a time in the output makes each comparison different.
- The Markdown shows at most 5000 characters. The whole output is compared. More than 10 million characters are an error.

**The command runs two times, with your real settings, rights and variables**, also in the copy. A command such as
`git config --global` or `npm publish` does there what it always does. So take one that changes nothing.

**Look at the Markdown before you publish it.** An output can have secrets or private data, and all in a pull request of a public
repository is public. The ability replaces only the two folders and your home folder.

### What the older copy has

Nothing changes in your repository: not the files, the index, the branches, the stash or the worktrees. The copy is in the
temporary folder, and goes away also after an error or Ctrl-C. It copies the files of one commit, but no history, so it is
fast for a large repository too.

- It has the whole history and the tags. If your repository has an `origin`, the copy has its address too, and your
  branches are there as `origin/…`.
- **It has no installed packages, no ignored files such as `.env`, and no submodules.** `setup` runs first in the copy, for
  example `["bun","install"]` or `["git","submodule","update","--init"]`.
- The folder of now is as it is, with its ignored files. So build it again if the command uses what you built.
- Hooks of Git do not run when the copy is made. Files of Git LFS are there if you have the program and the old files.
- It does not work in a clone with `--filter` that does not have the old files, or if a shallow clone does not have the commit.
- It needs `sh`. Colours are taken out, and there is no terminal and no input.
