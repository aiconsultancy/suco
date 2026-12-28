# Examples

A small project with its own abilities, and what an agent does with them. A test runs each
command here and compares the result, so the examples work.

| Ability                                                        | What it shows                                                             |
| -------------------------------------------------------------- | ------------------------------------------------------------------------- |
| [`check-env`](.agents/abilities/check-env)                     | Read files, and give an error that the caller can handle                  |
| [`list-changes`](.agents/abilities/list-changes)               | Run a program                                                             |
| [`check-deploy`](.agents/abilities/check-deploy)               | A bigger ability that uses these two, and `ping-host` of Suco             |
| [`check-disk-space`](.agents/abilities/check-disk-space)       | Use a function of Node, which is the same on Linux, macOS and Windows     |
| [`find-old-worktrees`](.agents/abilities/find-old-worktrees)   | Read what a program prints, and leave out what is not safe                |
| [`free-disk-space`](.agents/abilities/free-disk-space)         | Delete something, but only what the one above finds                       |
| [`check-servers`](.agents/abilities/check-servers)             | A workflow in YAML: join others without code                              |
| [`check-sites`](.agents/abilities/check-sites)                 | A workflow that uses one ability many times                               |
| [`write-status-page`](.agents/abilities/write-status-page)     | Write a local HTML page from past website checks                          |
| [`check-dns`](.agents/abilities/check-dns)                     | A workflow that compares a file with what is there now                    |
| [`check-namespace`](.agents/abilities/check-namespace)         | Summarize Kubernetes workload problems                                    |
| [`send-new-alerts`](.agents/abilities/send-new-alerts)         | Send new Prometheus alerts with Kubernetes details to ntfy                |
| [`report-new-errors`](.agents/abilities/report-new-errors)     | Turn new Sentry errors into GitHub issues                                 |
| [`report-broken-sites`](.agents/abilities/report-broken-sites) | A workflow that writes: an issue for each problem, and never a second one |

A workflow has only a `workflow.yaml`. The others have a `contract.ts`, which says what they take and
give, and a `run.ts`, which does the work. To make one like these, call `create-ability`, or run
`suco run create-ability --input '{"repository":".","name":"check-env","description":"…"}'`.

## Small abilities

This project needs three settings, and `.env` has two of them:

```sh
suco run check-env
```

```json
{ "missing": ["MAIL_KEY"] }
```

There were two commits since the last tag:

```sh
suco run list-changes
```

```json
{ "tag": "v1.0.0", "commits": ["fix: send mail once", "feat: send mail"] }
```

## A bigger ability

`check-deploy` lists the others in `uses`, and it can call only these. In `errors`, it has what
they can fail with, so that its caller knows it.

```sh
suco run check-deploy --input '{"server":"127.0.0.1"}'
```

```json
{
  "ready": false,
  "problems": ["MAIL_KEY is not in .env"],
  "changes": ["fix: send mail once", "feat: send mail"]
}
```

## A workflow

`check-servers` has only a [`workflow.yaml`](.agents/abilities/check-servers/workflow.yaml). It calls
`list-changes` once and `ping-host` for each server, and gives a text for each that does not answer:

```sh
suco run check-servers --input '{"servers":["127.0.0.1"]}'
```

```json
{
  "changes": ["fix: send mail once", "feat: send mail"],
  "problems": []
}
```

## Check real things, and act on them

The next three use the [first-party abilities](../docs/add.md) `network` and `github`. Here they look at
Suco itself. For your own project, change only the addresses, the file or the name of the repository.

Copy their folders to the `.agents/abilities` of your project, with `config/dns.yaml`, and read them. Then run
`suco add network --project`, `suco add github --project` and
`suco trust check-sites check-dns report-broken-sites`.

The first two only look, and give a list. The third one acts on such a list. So you can add another
reaction, such as a message, and the check stays as it is.

### One check for many websites

These are the documentation of Suco, its repository and its package:

```sh
suco run check-sites --input '{"sites":[
  "https://aiconsultancy.github.io/suco/",
  "https://github.com/aiconsultancy/suco",
  "https://registry.npmjs.org/@aiconsultancy/suco"
]}'
```

```json
{
  "sites": [
    {
      "url": "https://aiconsultancy.github.io/suco/",
      "status": 200,
      "durationMs": 162,
      "certificateDaysLeft": 61
    },
    {
      "url": "https://github.com/aiconsultancy/suco",
      "status": 200,
      "durationMs": 507,
      "certificateDaysLeft": 31
    },
    {
      "url": "https://registry.npmjs.org/@aiconsultancy/suco",
      "status": 200,
      "durationMs": 157,
      "certificateDaysLeft": 52
    }
  ]
}
```

A website that is down has a `problem`, which says why. So does one whose certificate is wrong, or ends in
less than 14 days.

### A local status page

Copy and read `write-status-page`, then run `suco trust write-status-page`.
After the check above, choose which sites to show. Use the exact URLs you checked.
Use letters, numbers, spaces and hyphens for the names. Keep secrets out of URLs:
`check-sites` keeps its inputs and results in plain text.

```sh
suco run write-status-page --input '{"sites":[
  {"name":"Documentation","url":"https://aiconsultancy.github.io/suco/"},
  {"name":"Repository","url":"https://github.com/aiconsultancy/suco"}
]}'
```

```json
{ "path": "status.html" }
```

Open `status.html` in a browser. The page shows up to five checks per site, newest first,
or “No checks recorded”. `read-results` reads the last 30 runs of `check-sites` in this
project. The page leaves out URLs and error messages. It does not contact the sites or
publish anything. Move the file before you run `write-status-page` again.

### What should be, and what is

[`config/dns.yaml`](config/dns.yaml) says which addresses the DNS should give for the website of Suco. This
compares the file with what the DNS says now:

```sh
suco run check-dns
```

```json
{ "changed": [] }
```

All is as in the file. If somebody changes an address, the result has what should be there and what is there.
This is for a file with only one address:

```json
{
  "changed": [
    {
      "domain": "aiconsultancy.github.io",
      "wanted": [{ "type": "A", "values": ["185.199.108.153"], "more": false }],
      "found": [{ "type": "A", "values": ["192.0.2.1"], "more": false }]
    }
  ]
}
```

If no server gave an answer, `found` has a `problem` that says so.

For your own file, ask on a good day, and copy the `records`:

```sh
suco run lookup-dns --input '{"domain":"aiconsultancy.github.io","types":["A"]}'
```

```json
{
  "records": [
    {
      "type": "A",
      "values": [
        "185.199.108.153",
        "185.199.109.153",
        "185.199.110.153",
        "185.199.111.153"
      ],
      "more": false
    }
  ]
}
```

### An issue for each broken website

`report-broken-sites` calls `check-sites`, and makes sure that each website with a problem has an open issue.
**It writes on GitHub**, with your `gh`. To see first what it would report, call `check-sites` with the same
addresses. That changes nothing.

```sh
suco run report-broken-sites --input '{"repository":"acme/shop","sites":[
  "https://aiconsultancy.github.io/suco/",
  "https://shop.invalid/"
]}'
```

```json
{
  "issues": [
    {
      "site": "https://shop.invalid/",
      "issue": "https://github.com/acme/shop/issues/1",
      "isNew": true
    }
  ]
}
```

The next day, the website is still down. The same command finds that issue, and makes no second one:

```sh
suco run report-broken-sites --input '{"repository":"acme/shop","sites":["https://shop.invalid/"]}'
```

```json
{
  "issues": [
    {
      "site": "https://shop.invalid/",
      "issue": "https://github.com/acme/shop/issues/1",
      "isNew": false
    }
  ]
}
```

### Each day, without an agent

Your computer can do this each day, with a timer and a service as in [Run at set times](../docs/schedule.md).
The timer has `OnCalendar=daily`, and the service has these two lines:

```ini
WorkingDirectory=%h/shop
ExecStart=%h/.bun/bin/suco run report-broken-sites --input '{"repository":"acme/shop","sites":["https://shop.example/"]}'
```

`WorkingDirectory` is the folder of the project. `check-sites` has the line `keepResults: 30`, so Suco keeps its
last 30 results, also if `report-broken-sites` calls it. So you see later which websites had a problem, and when:

```sh
suco code '
  const { results } = await tools["read-results"]({ ability: "check-sites", limit: 30 });
  return results.map(({ at, output }) => ({
    day: at.slice(0, 10),
    broken: output.sites.filter((site) => site.problem).map((site) => site.url),
  }));
'
```

```json
{
  "value": [
    { "day": "2026-12-26", "broken": [] },
    { "day": "2026-12-27", "broken": ["https://shop.invalid/"] },
    { "day": "2026-12-28", "broken": ["https://shop.invalid/"] }
  ]
}
```

[Kept results](../docs/state.md#kept-results) are plain text on your disk, with the addresses. So do not check an
address that has a password or a key in it. `suco state check-sites --clear` removes them.

## Tell people what is new

### Prometheus alerts with Kubernetes details

In `examples/`, run `suco add prometheus --project`, `suco add kubernetes --project` and
`suco add messages --project`. Review the workflows and run `suco trust check-namespace send-new-alerts`.
Set [PROMETHEUS_URL](../docs/prometheus.md). Preview the alerts with `suco run read-prometheus-status`.
Check the `kubectl` context and a namespace from the labels. This only reads:

```sh
suco run check-namespace --input '{"context":"prod","namespace":"shop"}'
```

```json
{
  "problems": "Pod api-7d9f: CrashLoopBackOff\nDeployment api: MinimumReplicasUnavailable",
  "morePods": false
}
```

**This sends a message you cannot recall (`destroys`).** Set `NTFY_URL` and `NTFY_ACCESS_TOKEN` for a
[private server](../docs/messages.md#ntfy). Verify that only your team can read the topic. The workflow
refuses ntfy.sh, where anyone who knows a topic name can read it. Check names, labels and summaries first.
Redaction can miss secrets.

```sh
suco run send-new-alerts --input '{"context":"prod","topic":"shop-alerts-x7Kq"}'
```

```json
{
  "new": [
    "KubePodCrashLooping: API keeps restarting\nPod api-7d9f: CrashLoopBackOff\nDeployment api: MinimumReplicasUnavailable",
    "HostDown: db:9100 is down"
  ],
  "messageId": "xE73Iyuabi",
  "firing": [
    {
      "alertname": "KubePodCrashLooping",
      "namespace": "shop",
      "severity": "critical"
    },
    { "alertname": "HostDown", "instance": "db:9100", "severity": "critical" }
  ],
  "more": false,
  "brokenRules": 0
}
```

Only new firing labels trigger a message. An alert that stops and returns is new again.
The workflow stops if Prometheus returns more than 50 alerts or 50 broken rules. It remembers even the
alerts omitted from a long message. If the shortened text still exceeds 4096 UTF-8 bytes, nothing goes out.

### Sentry errors as GitHub issues

Run `suco add sentry --project` and `suco add github --project`. Set [SENTRY_TOKEN](../docs/sentry.md)
and check the account that `gh` uses. Preview candidates with
`suco run find-sentry-issues --input '{"organization":"acme","query":"age:-24h project:shop","sort":"new","pages":5}'`.

Review the workflow and run `suco trust report-new-errors`. **The next command creates GitHub issues
(`writes`)** for unresolved errors with a link. **Public issues expose the Sentry link**, organization and
issue ID, but not the error text.

```sh
suco run report-new-errors --input '{"organization":"acme","project":"shop","repository":"acme/shop"}'
```

```json
{
  "errors": [
    { "id": "1341191803", "issue": "https://github.com/acme/shop/issues/2" }
  ],
  "known": ["1341191803"],
  "more": false
}
```

The workflow reads up to five pages from the past day. If there are more, it stops before writing.
It skips known IDs and reuses open or closed issues titled `Sentry acme/1341191803` for that organization
and ID. Changing a title can cause duplicates. The lookup stops above 1000 issues.

Both workflows compare with the last success for the same input. They keep 20 [results](../docs/state.md#kept-results)
in plain text, including inputs. Missing history, overlapping
runs or a failure after a write can cause repeats. The previews read current data, not this history.

## What an ability did

The history shows what `check-deploy` did:

```sh
suco code '
  const { runs } = await tools["inspect-runs"]({ ability: "check-deploy" });
  return runs[0].steps.map((step) => step.ability).sort();
'
```

```json
{ "value": ["check-deploy", "check-env", "list-changes", "ping-host"] }
```

## Look, ask, then delete

A checkout in a Git worktree with its own `node_modules` is large, and agents that work side
by side leave many of them. Three abilities clean them up. Two only look, and the third
deletes, so its effect is `destroys`. You say to your agent:

```text
Use Suco: if less than 10% of the disk is free, find the worktrees that nobody used for
30 days. Show me the list, and delete them after I say yes.
```

The agent looks first. This changes nothing, so it can do it in one program:

```sh
suco code '
  const { freePercent } = await tools["check-disk-space"]({});
  if (freePercent >= 10) return { freePercent };
  return { freePercent, ...(await tools["find-old-worktrees"]({ days: 30 })) };
'
```

```json
{
  "value": {
    "freePercent": 6,
    "worktrees": [{ "folder": "/home/you/old-idea", "branch": "old-idea" }]
  }
}
```

After your yes, it calls the third one. A program in `code` cannot do that, because the ability
destroys. So it is a call of its own, and you can set your agent to ask for your approval of
such calls. If you do not ask for the list, an agent can delete at once:

```sh
suco run free-disk-space --input '{"belowPercent":10,"days":30}'
```

```json
{
  "freePercent": 11,
  "removed": [{ "folder": "/home/you/old-idea", "branch": "old-idea" }],
  "failed": []
}
```

The branch `old-idea` is still there. Worktrees with changes that are not in a commit stay,
and so do those that are locked, that have another worktree in them, or that Git changed in
the last 30 days. Files that Git
ignores, such as `.env`, go with the folder.

To use the three in your own project, copy their folders to its `.agents/abilities`, read
them, and run `suco trust free-disk-space`.

## Ad hoc, in code

If a combination is for this moment only, a program is enough. An agent sends it with the
tool `code`. In a terminal it is `suco code`.

Ask several things at the same time, and give only what matters:

```sh
suco code '
  const hosts = ["127.0.0.1", "shop.invalid", "mail.invalid"];
  const answers = await Promise.all(hosts.map((host) => tools["ping-host"]({ host })));
  return hosts.filter((_, i) => !answers[i].reachable);
'
```

```json
{ "value": ["shop.invalid", "mail.invalid"] }
```

Go on if one of them fails:

```sh
suco code '
  const jsonSchema = { type: "object", required: ["port"] };
  const check = async (path) => {
    try {
      await tools["validate-config"]({ path, jsonSchema });
      return [path, "correct"];
    } catch (e) {
      return [path, e._tag];
    }
  };
  const files = ["config/shop.yaml", "config/mail.yaml", "config/old.yaml"];
  return Object.fromEntries(await Promise.all(files.map(check)));
'
```

```json
{
  "value": {
    "config/shop.yaml": "correct",
    "config/mail.yaml": "ConfigInvalid",
    "config/old.yaml": "ConfigUnreadable"
  }
}
```

Use the answer of one ability for the next, also with those of the project:

```sh
suco code '
  const { commits } = await tools["list-changes"]({});
  if (!commits.some((commit) => commit.startsWith("feat"))) return "Nothing new";
  const { missing } = await tools["check-env"]({});
  return { features: commits.filter((commit) => commit.startsWith("feat")), missing };
'
```

```json
{ "value": { "features": ["feat: send mail"], "missing": ["MAIL_KEY"] } }
```

If you write the same program a second time, make it an ability, so that the next agent finds
it.
