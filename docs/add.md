# Add abilities

`suco add` copies abilities to `~/.agents/abilities`, so that you can use them in all your projects. An agent
that is already connected sees them after it starts Suco again.

## First-party abilities

These come from the makers of Suco. They are only for people who use a certain system, so they are not built
in. Add them by a name:

```sh
suco add github-pages
```

They fit the version of Suco that you have. After an update of Suco, run the command again to update them too.

### Cloud and containers

| Name           | What you get                                                               |
| -------------- | -------------------------------------------------------------------------- |
| `aws`          | [Find workloads, read log errors and compare costs](aws.md)                |
| `azure`        | [Find what runs or is unused, read log errors and compare costs](azure.md) |
| `cloudflare`   | [List zones, manage DNS records and purge cached URLs](cloudflare.md)      |
| `digitalocean` | [List, create and delete droplets](digitalocean.md)                        |
| `docker`       | [Check containers, read logs and update Compose projects](docker.md)       |
| `hetzner`      | [List, create and delete servers](hetzner.md)                              |
| `kubernetes`   | [Check workloads, read logs, restart and scale](kubernetes.md)             |
| `supabase`     | [Check projects, advisors and logs](supabase.md)                           |
| `terraform`    | [See what a change would do, what drifted, and the state](terraform.md)    |

### Servers and home

| Name             | What you get                                                                 |
| ---------------- | ---------------------------------------------------------------------------- |
| `home-assistant` | [See and control the devices of a home](home-assistant.md)                   |
| `launchd`        | [Start programs at set times on a Mac](launchd.md)                           |
| `letsencrypt`    | [Get and renew TLS certificates](letsencrypt.md)                             |
| `linux`          | [Patch Linux hosts and manage packages and services](linux.md)               |
| `network`        | [Look up DNS, check TCP ports and check websites](network.md)                |
| `nix`            | [Find packages, and see what a new configuration of NixOS changes](nix.md)   |
| `proxmox`        | [List, start, stop and snapshot virtual machines and containers](proxmox.md) |
| `restic`         | [Check backups, find a file in snapshots and restore it](restic.md)          |
| `ssh`            | [Run scripts, copy files and wait for servers](ssh.md)                       |
| `system`         | [See how full and how busy computers are](system.md)                         |
| `tailscale`      | [List devices, check a connection and read settings](tailscale.md)           |

### Code and security

| Name              | What you get                                                                 |
| ----------------- | ---------------------------------------------------------------------------- |
| `coding-agents`   | [Give Claude Code, Codex or OpenCode a question or a task](coding-agents.md) |
| `git`             | [Find work, run pre-commit checks, and compare command output](git.md)       |
| `github`          | [Ensure issues, wait for checks and add PR evidence](github.md)              |
| `github-pages`    | [Publish a static website](github-pages.md)                                  |
| `gitlab`          | [Ensure issues and read failed pipelines](gitlab.md)                         |
| `leaked-secrets`  | [Find secrets in files and in Git history](leaked-secrets.md)                |
| `vulnerabilities` | [Find vulnerable packages, and check a new one](vulnerabilities.md)          |

### Work items and messages

| Name           | What you get                                                           |
| -------------- | ---------------------------------------------------------------------- |
| `atlassian`    | [Work with issues of Jira, and read pages of Confluence](atlassian.md) |
| `azure-devops` | [Say why a pipeline failed, and work with work items](azure-devops.md) |
| `linear`       | [Find and create issues](linear.md)                                    |
| `messages`     | [Send a message to Telegram, Discord or ntfy](messages.md)             |
| `notion`       | [Find, read, add and change pages and rows of databases](notion.md)    |
| `slack`        | [Read channels and threads, and find messages](slack.md)               |

### Monitoring

| Name         | What you get                                                                |
| ------------ | --------------------------------------------------------------------------- |
| `grafana`    | [Find and update dashboards, read alerts and silence alerts](grafana.md)    |
| `prometheus` | [Ask for values, and see what is down and which alerts fire](prometheus.md) |
| `sentry`     | [Find errors, inspect events and update issues](sentry.md)                  |

### Data, files and web

| Name           | What you get                                                                 |
| -------------- | ---------------------------------------------------------------------------- |
| `browser`      | [Read web pages, test steps, and show what changed](browser.md)              |
| `databases`    | [Inspect SQL schemas, read data and explain queries](databases.md)           |
| `mongodb`      | [Inspect collections, sample fields and explain queries](mongodb.md)         |
| `pdf`          | [Read text, render page images, and combine or rotate PDFs](pdf.md)          |
| `spreadsheets` | [See what is in Excel and CSV files, and ask them with SQL](spreadsheets.md) |
| `web-pages`    | [Read a web page as Markdown, or a feed, without a browser](web-pages.md)    |

## Abilities of other people

**Read the code first.** `add` does not run it, but the next start of Suco does, with your permissions.

```sh
suco add owner/repo                # all its abilities
suco add owner/repo say-hello      # one ability, and those that it uses
suco add owner/repo#v1.2.0         # from a branch, a tag or a full commit
suco add git@github.com:owner/private-repo.git
suco add ./tools                   # from a folder on this computer
```

## Add them to a project

With `--project`, `suco add` copies the abilities to `.agents/abilities` of the project that you are in, for all
who work on it. Commit the files. Each person then [trusts](trust.md) them once:

```sh
suco add github-pages --project
suco trust publish-github-pages
```

The abilities of a project can use only those of Suco and those beside them. So a
[workflow](workflows.md) of a project can call such an ability only if the project has it.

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
- Your own abilities, first-party abilities, those of a project, and those that you add from a path have no namespace.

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
