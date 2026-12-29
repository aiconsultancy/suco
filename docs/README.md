# Suco documentation

Suco gives AI agents typed abilities that they can find, run and combine. If you are new here,
install Suco first, and then read the concepts.

## Start

- [Install Suco](../README.md): Install the command, and run your first ability.
- [Use Suco from an agent](agents.md): Add the plugin or the MCP server, and remind other agents.
- [Concepts](concepts.md): The words that Suco uses, and how the parts fit together.
- [Architecture](architecture.md): See how Suco turns new Prometheus alerts into one message with Kubernetes details.

## Use abilities

- [Abilities catalogue](catalogue.md): All built-in and first-party abilities, with a filter.
- [Combine abilities in code](code.md): Call several abilities in one short program.
- [Show what a change does](evidence.md): Put a picture, an output or a diagram, before and after, into a pull request.
- [Secrets](secrets.md): Give an ability a key, also from 1Password, a cloud or an encrypted file.
- [Run history](history.md): See what an ability did, step by step.
- [Traces and logs](traces.md): Send what Suco does to an OpenTelemetry tool.
- [Run at set times](schedule.md): Start an ability with a systemd timer.
- [Run abilities on events](daemon.md): Use cron or an installed service on Linux or macOS.

## Write abilities

- [Write an ability](write.md): A contract, a behaviour, and what they can import.
- [Workflows](workflows.md): Join abilities in a YAML file, without code.
- [State and kept results](state.md): Remember something between calls.
- [Find work that agents repeat](repeated-work.md): Get ideas for abilities from your agent history.
- [Examples](../examples/README.md): A project with abilities and workflows you can run.

## Share and trust

- [Trust the abilities of a project](trust.md): Why Suco asks before it runs code of a project.
- [Add abilities](add.md): Get first-party abilities, and those of other people.
- [Share your abilities](share.md): Publish your abilities, so that others can find them.
- [Move to the Subspace collection](../SUBSPACE.md): For abilities that Suco had before 0.2.

## Event daemon design

- [Intent](changes/event-daemon/intent.md): Why Suco runs abilities on events.
- [Specification](changes/event-daemon/spec.md): Service and trigger behaviour.
- [Delivery plan](changes/event-daemon/delivery.md): Implementation and checks.

## First-party abilities

These come from the makers of Suco, and are not built in. [Add](add.md) only those that you need. The next sections have
all of them.

## Cloud and containers

- [AWS](aws.md): Find workloads across regions, read log errors and compare costs.
- [Azure](azure.md): Find what runs and what is unused, read log errors and compare costs.
- [Cloudflare](cloudflare.md): List zones, manage DNS records and purge cached URLs.
- [DigitalOcean](digitalocean.md): List, create and delete droplets.
- [Docker](docker.md): Check containers, read logs, restart containers and update Compose projects.
- [Hetzner Cloud](hetzner.md): List, create and delete servers.
- [Kubernetes](kubernetes.md): Check workloads, read logs, restart and scale.
- [Supabase](supabase.md): See if projects are healthy, what is unsafe or slow, and why something fails.
- [Terraform](terraform.md): See what a change would delete, replace or make, and what is in the state.

## Servers and home

- [Home Assistant](home-assistant.md): See and control the devices of a home.
- [launchd](launchd.md): Start programs at set times on a Mac, and see if they work.
- [Let's Encrypt](letsencrypt.md): Get and renew TLS certificates.
- [Linux](linux.md): Patch Linux hosts and manage packages and services.
- [Network](network.md): Look up DNS records, check TCP ports and check a website and its certificate.
- [Nix](nix.md): Find packages, and see what NixOS computers run and what a new configuration changes.
- [Proxmox](proxmox.md): List, start, stop and snapshot virtual machines and containers.
- [Restic](restic.md): Check backups, find a file in snapshots and restore it.
- [SSH](ssh.md): Run scripts, copy files, and wait for servers to answer.
- [System](system.md): See how full and how busy computers are, and what runs on them.
- [Tailscale](tailscale.md): List devices, check a connection and read settings.

## Code and security

- [Coding agents](coding-agents.md): Give Claude Code, Codex or OpenCode a question or a task.
- [Git](git.md): Find uncommitted work and merged branches, run pre-commit checks, and compare command output.
- [GitHub](github.md): Ensure issues, wait for pull request checks and add pull request evidence.
- [GitHub Pages](github-pages.md): Publish a static website.
- [GitLab](gitlab.md): Ensure issues and read failed pipelines.
- [Leaked secrets](leaked-secrets.md): Find passwords, tokens and keys before a commit, and in the history of Git.
- [Vulnerabilities](vulnerabilities.md): Find vulnerable packages and check a package before you add it.

## Work items and messages

- [Atlassian](atlassian.md): Work with issues of Jira, and find and read pages of Confluence.
- [Azure DevOps](azure-devops.md): Say why a pipeline failed, and find, read, create and change work items.
- [Linear](linear.md): Find and create issues.
- [Messages](messages.md): Send a message to Telegram, Discord or ntfy.
- [Notion](notion.md): Find, read, add and change pages, and ask databases for their rows.
- [Slack](slack.md): Read channels and threads, and find messages.

## Monitoring

- [Grafana](grafana.md): Find and update dashboards, read alerts and silence alerts.
- [Prometheus](prometheus.md): Ask for values, and see what is down and which alerts fire.
- [Sentry](sentry.md): Find errors, read where in the code they are, and resolve or assign them.

## Data, files and web

- [Browser](browser.md): Read web pages, test steps in a real browser, and show in one picture what changed.
- [Databases](databases.md): Inspect SQL schemas, read data and explain queries.
- [MongoDB](mongodb.md): Inspect collections, sample fields, query documents and explain plans.
- [PDF](pdf.md): Read the text, make images of the pages, and join, select or turn pages.
- [Spreadsheets](spreadsheets.md): See what is in Excel and CSV files, and ask them with SQL.
- [Web pages](web-pages.md): Read a web page as Markdown, or a feed, without a browser.

## Reference

- [Commands](commands.md): Each `suco` command and its flags.
- [Settings and files](settings.md): Environment variables, and where Suco keeps its files.
- [Use abilities in Alchemy](alchemy.md): Tools and durable steps for programs in the cloud.

## Work on Suco

- [Develop Suco](develop.md): Set up a checkout, run the checks, and add an ability.
- [Release Suco](release.md): Publish a version, for maintainers.
- [The design of composition](design/composition.md): Why workflows and programs work as they do.
