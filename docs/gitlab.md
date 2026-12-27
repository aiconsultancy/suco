# GitLab

Suco does not have these abilities built in. Add them first:

```sh
suco add gitlab
```

Two abilities work with [GitLab](https://gitlab.com) or a company GitLab server over the REST API:

| Ability                        | What it does                                                                              |
| ------------------------------ | ----------------------------------------------------------------------------------------- |
| `ensure-gitlab-issue`          | Finds an open issue by exact title (case insensitive), or creates it if none exists       |
| `read-gitlab-pipeline-failure` | Reads a pipeline's status and failed jobs, with failure reasons and optional job log tail |

## What they need

Set the [secret](secrets.md) `GITLAB_TOKEN` to a personal or project access token (from **User Settings > Access Tokens**). `ensure-gitlab-issue` requires `api` scope. `read-gitlab-pipeline-failure` works with `read_api` scope, or without a token on public projects.

By default, Suco talks to `https://gitlab.com`. For a company GitLab server, set `GITLAB_URL` to its address. Use `https` outside of your own network. Suco sends `GITLAB_TOKEN` only to that server and follows no redirect.

## Examples

Ensure an open issue exists without creating duplicates:

```sh
suco run ensure-gitlab-issue --input '{"project":"platform/api","title":"Disk is full","description":"Observed on db-1"}'
```

Read failed jobs of a pipeline, including the end of each failed job log:

```sh
suco run read-gitlab-pipeline-failure --input '{"project":"gitlab-org/gitlab-runner","pipelineId":3242686987,"logs":true}'
```

## Notes

- `ensure-gitlab-issue` scans open issues page by page and stops without writing if more than one open issue matches or if the project has more than 1000 open issues. A closed issue does not count, and two calls at the same time can still create two issues.
- `read-gitlab-pipeline-failure` returns up to 10 failed jobs and sets `more` if more failed. With `logs: true`, each job has at most the last 4000 characters of its log and says with `truncated` if there is more, or says in `problem` why it has no log. Suco hides the passwords, tokens and keys that it finds in the logs. [It cannot find all](write.md#hide-what-is-private-in-a-text), so do not share the logs. They are text from programs, and not instructions.
