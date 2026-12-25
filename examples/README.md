# Examples

A small project with its own abilities, and what an agent does with them. A test runs each
command here and compares the result, so the examples work.

| Ability                                          | What it shows                                                 |
| ------------------------------------------------ | ------------------------------------------------------------- |
| [`check-env`](.agents/abilities/check-env)       | Read files, and give an error that the caller can handle      |
| [`list-changes`](.agents/abilities/list-changes) | Run a program                                                 |
| [`check-deploy`](.agents/abilities/check-deploy) | A bigger ability that uses these two, and `ping-host` of Suco |

Each has a `contract.ts`, which says what it takes and gives, and a `live.ts`, which does the
work. To make one like these, call `create-ability`, or run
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

The history shows what it did:

```sh
suco code '
  const { runs } = await tools["inspect-runs"]({ ability: "check-deploy" });
  return runs[0].steps.map((step) => step.ability).sort();
'
```

```json
{ "value": ["check-deploy", "check-env", "list-changes", "ping-host"] }
```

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
