# Add abilities from a Git repository

`suco add` copies abilities of other people to `~/.agents/abilities`, so that you can use them in all your
projects.

**Read the code first.** `add` does not run it, but the next start of Suco does, with your permissions.

```sh
suco add owner/repo                # all its abilities
suco add owner/repo say-hello      # one ability, and those that it uses
suco add owner/repo#v1.2.0         # from a branch, a tag or a full commit
suco add git@github.com:owner/private-repo.git
```

An agent that is already connected sees the new abilities after it starts Suco again.

## Find abilities to add

```sh
suco run find-shared-abilities --input '{"query":"rss"}'
```

This searches the repositories on GitHub that have the topic `suco-abilities`. It reads the
[index](share.md) of at most 100 of them, and returns at most 50 abilities. It does not run their code.

Everybody can give a repository this topic, and nobody checks the abilities or their texts.

To find private repositories too, set the [secret](secrets.md) `GITHUB_TOKEN` to a token that can read them.

## Namespaces

The owner of the repository comes before the name of the ability. So abilities with the same name from two
people work side by side:

```sh
suco add laranja/tools
suco run laranja/say-hello --input '{"name":"you"}'
```

The owner, here `laranja`, is the **namespace**:

- It is in lower case, and does not have the host. `laranja` on GitHub and `laranja` on GitLab have the same
  namespace.
- The `~` before a user of SourceHut is left out.
- If the owner has a character that is not a letter, a digit or a single hyphen, `add` stops. Clone the
  repository, and add its path instead.
- Your own abilities, those of a project, and those that you add from a path have no namespace.

An agent sees `laranja_say-hello`, because the name of an MCP tool cannot have a `/`.

## Update or remove an ability

- **To update,** run the same `suco add` command again. Suco does not replace an ability that you made or
  changed.
- **To remove,** delete its folder in `~/.agents/abilities/<owner>`.

The file `.origin.json` in that folder has the exact commit that the ability comes from.

An older Suco added abilities without a namespace. Delete such a folder, and add the ability again.

## Collections

The [Subspace collection](https://github.com/aiconsultancy/subspace/tree/main/abilities) has abilities for the
issues, projects and decisions of Subspace. Read its code, and then run `suco add aiconsultancy/subspace`. If
you used the Subspace abilities that were in Suco before, read the [migration guide](../SUBSPACE.md).
