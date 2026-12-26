# Examples

A small project with its own abilities, and what an agent does with them. A test runs each
command here and compares the result, so the examples work.

| Ability                                                      | What it shows                                                         |
| ------------------------------------------------------------ | --------------------------------------------------------------------- |
| [`check-env`](.agents/abilities/check-env)                   | Read files, and give an error that the caller can handle              |
| [`list-changes`](.agents/abilities/list-changes)             | Run a program                                                         |
| [`check-deploy`](.agents/abilities/check-deploy)             | A bigger ability that uses these two, and `ping-host` of Suco         |
| [`check-disk-space`](.agents/abilities/check-disk-space)     | Use a function of Node, which is the same on Linux, macOS and Windows |
| [`find-old-worktrees`](.agents/abilities/find-old-worktrees) | Read what a program prints, and leave out what is not safe            |
| [`free-disk-space`](.agents/abilities/free-disk-space)       | Delete something, but only what the one above finds                   |
| [`check-servers`](.agents/abilities/check-servers)           | A workflow in YAML: join others without code                          |

All but the last have a `contract.ts`, which says what they take and give, and a `live.ts`, which
does the work. To make one like these, call `create-ability`, or run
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
