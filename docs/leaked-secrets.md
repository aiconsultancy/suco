# Leaked secrets

Suco does not have these abilities built in. Add them first:

```sh
suco add leaked-secrets
```

Two abilities find passwords, tokens and keys with [gitleaks](https://github.com/gitleaks/gitleaks):

| Ability                       | What it answers                                             |
| ----------------------------- | ----------------------------------------------------------- |
| `find-secrets-in-files`       | Am I about to commit a secret, or is one in the files here? |
| `find-secrets-in-git-history` | Was a secret ever in a commit, also if it is gone now?      |

They need Git 2.31 and `gitleaks` 8.27, or newer ones, in the `PATH`, for example with `mise use -g gitleaks` or `brew install gitleaks`. They change
nothing, and use no network.

**No answer and no error has the secret.** It stays in the memory of the ability, also if it is a part of the name of a file. There
you see `<key>`.

**gitleaks knows a secret only by its form.** A password in a sentence can still be there.

## Before a commit

```sh
suco run find-secrets-in-files --input '{"staged":true}'
```

Stage your files first. It looks at the lines that you add, in the whole repository. If a key is there, take it out of the file,
and stage the file again. If nobody else could see the file, the key is still good.

The checks of a repository often do this too, and [`run-pre-commit-checks`](git.md#check-before-you-commit) runs them.

Without `staged`, it looks at all files in `folder`, also at those that Git does not know. **`ignored: true`** says that Git ignores
the file. A key can be right there, as in a `.env`.

## In the history

```sh
suco run find-secrets-in-git-history --input '{"folder":"."}'
```

It looks at all branches, tags and stashes of this clone, and gives each secret one time. `commit`, `date`, `file` and `line` are of
the oldest commit that added it, `times` says how often one did, and `nowIn` has the files that still have it.

**If it finds a key, first make a new one and end the old one.** Then clean the files, and the history if you want. A commit that was
on a server can have copies that nobody can delete. The ability cannot say if a commit was pushed, or if somebody saw it.

A history of 50,000 commits needs about half a minute. For a very large one, set `timeoutSeconds` up to 600.

## What nobody saw

**`notSeen` says what is missing in an answer.** Only if it is empty, no secret found means that gitleaks looked at all that it can:

- files that it could not open, and the older commits of a shallow clone,
- how many secrets the rules of the repository hide, in its `.gitleaks.toml` or with a comment `gitleaks:allow`,
- that there is a `.gitleaksignore`. What it names is not counted.

gitleaks itself never looks at these, and `notSeen` does not name them: archives, links, `node_modules`, lock files, pictures, the
history of submodules, a key that somebody added only while resolving a merge, and commits that no branch has any more. A server can
still have those.

If a scan did not run to its end, you get the error `ScanFailed`, and never an empty list. For commits, there is a proof: after the last one, gitleaks gets a commit with a test key, and must find it. That commit is only in a temporary folder. A clone without its old files, as with
`--filter`, gives this error too.
