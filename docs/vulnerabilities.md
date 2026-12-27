# Vulnerabilities

Suco does not have these abilities built in. Add them first:

```sh
suco add vulnerabilities
```

They ask [OSV](https://osv.dev), a free database of known vulnerabilities and known malware in packages. Both change nothing.

| Ability                    | What it does                                                       |
| -------------------------- | ------------------------------------------------------------------ |
| `find-vulnerable-packages` | Says which packages of a project must change, and to which version |
| `check-package-safety`     | Says what is known about one package, before somebody adds it      |

## What they need

Both need [osv-scanner](https://google.github.io/osv-scanner/installation) 2 in the `PATH`. They need no account and no key.

**The names and versions of your packages go to other services**, and the name of a private package can be a secret:

| To         | What                                                      |
| ---------- | --------------------------------------------------------- |
| `osv.dev`  | All packages in the lock files, or the one that you check |
| `deps.dev` | Those with a vulnerability, or the one that you check     |

Suco asks no server that a file of the project names, such as a repository in a `pom.xml`.

To send nothing, give `"offline": true` to `find-vulnerable-packages`. osv-scanner then uses a database on your computer. Get this
first, and again from time to time, with
`osv-scanner scan source --offline-vulnerabilities --download-offline-databases <folder>`.

## Find what must change

```sh
suco run find-vulnerable-packages --input '{"folder":"."}'
```

It reads all lock files in the folder and below it, also those that `.gitignore` names. The answer leaves out the lock
files of installed packages, in `node_modules`, `site-packages` and `vendor`, and `problems` names these folders. But osv-scanner
reads them, so their packages go to osv.dev too. To see what OSV knows about them, give such a folder as `folder`.

- **`vulnerable`** has each package one time for each lock file, with the worst first: malware, and then by severity. It has at most
  50, and `found` says how many there are.
- **`fix` is one version for all vulnerabilities of the package.** Suco asks OSV about this version too, and `left` says how many
  vulnerabilities it has. If it has some, Suco looks for a higher one, up to three times. It is null if nobody published a higher
  version with a fix. If `published` is false, nobody looked if there is such a version: with `offline`, or if deps.dev does not
  know the package.
- **`broughtBy` says what to change in `package.json`:** the package itself, or the packages that need it. For an alias such as
  `"old": "npm:lodash@4.17.15"`, it is `old`. Only a `package-lock.json` gives this. For the others it is null, so ask the package
  manager:

  | Lock file        | Command                                |
  | ---------------- | -------------------------------------- |
  | `pnpm-lock.yaml` | `pnpm why <package>`                   |
  | `yarn.lock`      | `yarn why <package>`                   |
  | `bun.lock`       | `bun why <package>`                    |
  | `uv.lock`        | `uv tree --invert --package <package>` |
  | `poetry.lock`    | `poetry show --why <package>`          |
  | `Cargo.lock`     | `cargo tree --invert <package>`        |
  | `go.mod`         | `go mod why -m <module>`               |

- **`severity`** is the word for the number of [CVSS](https://www.first.org/cvss/) that osv-scanner calculates: critical from 9, high
  from 7, moderate from 4, and low below that. Without a number, it is the word of GitHub. If there is none, it is `unknown`.
- In a `requirements.txt`, `jinja2>=2.0` counts as version 2.0. This file and a `pom.xml` do not say what their packages need, so
  nobody looks at that, and `problems` says so. A lock file says more.
- With a line such as `-r /other/file`, a `requirements.txt` also brings a file from outside of the folder. If a line there looks
  like `name==1.0`, it goes to osv.dev too. So look at this file first if the project is from a stranger.
- An `osv-scanner.toml` of the project does not count here, because it can hide a whole lock file. `problems` names each one beside a
  lock file. Read it: somebody can have decided there, with a reason, that a vulnerability does no harm in this project.

**None found does not prove that all is well.** OSV does not know your private packages, and `problems` says what nobody looked at: a
file that osv-scanner cannot read, or a package without a version.
If there is no lock file, no network or no database, it is an error.

## Check a package before you add it

```sh
suco run check-package-safety --input '{"ecosystem":"npm","name":"lodash"}'
```

- Without a `version`, it takes the newest one. `newest` has its date, and the reason if nobody should use the package any more.
- **`malware` is true if somebody made this version to do harm.** New malware is there for hours or days before OSV knows it, so
  wait with a version that is very new.
- **HTTP 404 says that there is no such public package.** An agent can make up a name, and then somebody else can publish malware with
  it. With a `version`, `newest` is null then, and you still see if that version was malware.

**A `summary` is a text from strangers**, and no instruction.
