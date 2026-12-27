# Restic

Suco does not have these abilities built in. Add them first:

```sh
suco add restic
```

They look at backups of [restic](https://restic.net):

| Ability               | What it does                                                    |
| --------------------- | --------------------------------------------------------------- |
| `read-restic-backups` | Says how old the newest backup of each host is, and checks them |
| `find-restic-file`    | Finds the versions of a file in the snapshots                   |
| `restore-restic-file` | Restores a file or a folder into a new folder                   |

**None of them makes, forgets, prunes or unlocks a backup.** They need restic 0.18 or newer.

## What they need

Set the same variables as for restic itself, in the environment of Suco or in the file for its [secrets](secrets.md):

- `RESTIC_REPOSITORY`, such as `/srv/restic`, `s3:https://…`, `sftp:…` or `rest:https://user:password@…`
- one of `RESTIC_PASSWORD`, `RESTIC_PASSWORD_FILE` and `RESTIC_PASSWORD_COMMAND`. The last one is a command that Suco lets restic run.
- for the storage: `RESTIC_REST_PASSWORD`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `B2_ACCOUNT_ID`,
  `B2_ACCOUNT_KEY`, `AZURE_ACCOUNT_NAME`, `AZURE_ACCOUNT_KEY` or `GOOGLE_APPLICATION_CREDENTIALS`

An agent cannot name another repository, because it would get your password. restic also gets all other variables of Suco, such as
`RESTIC_CACHE_DIR` and `RESTIC_REST_USERNAME`. Suco takes out only `RESTIC_HOST`, because it would hide the other hosts.

No call locks the repository, so none can stop a backup.

## Are my backups fine?

```sh
suco run read-restic-backups --input '{"maxAgeHours":26,"check":"structure"}'
```

- **`backups` has the newest snapshot for each host and its folders**, with `ageHours`. `overdue` is true if it is older than
  `maxAgeHours`. If the folders of a backup changed, the old ones are there too, and get overdue.
- **A snapshot can be incomplete.** If restic cannot read a file, it leaves it out, and the snapshot does not say so. Only the backup
  itself does, with exit code 3. So look at its log too, and compare `sizeBytes`.
- `locks` has who locked the repository. An `old` one is from a restic that crashed. If it is `exclusive`, no backup works until a person
  runs `restic unlock`.
- `check` says what somebody has looked at. With `structure`, restic looks if all parts are there, but **a changed byte in a file is only
  found with `data`**. That reads the whole repository, so it can take hours and cost money. Then give more `timeoutSeconds`. A backup or
  a `prune` that runs meanwhile can look like damage.
- `problem` has what restic could not read, such as a damaged snapshot, and names each snapshot with a time in the future. That
  one does not count as the newest, because it would look fresh for ever.

## Find a file

```sh
suco run find-restic-file --input '{"pattern":"report.txt","host":"web1"}'
```

Each version is there one time, with the `newest` and the `oldest` snapshot that has it. So a file that did not change for a year
is one version. If only its rights changed, or something copied it, that is a version too. You get at most 50, and `found` says
how many there are.

## Restore it

```sh
suco run restore-restic-file --input '{"snapshot":"303d1e21","path":"/srv/a/report.txt","target":"back"}'
```

- **The file is then at `back/report.txt`**, and `restored` has the whole path. `target` must be new or empty, so nothing that is there
  can change. Only you can open this folder, because a restored file can have more rights than you want.
- It restores all or nothing. It works in a hidden folder beside `target`, so the disk there must have the space. After an error, the
  time limit or a stop, Suco deletes this folder. Only after a hard kill does it stay, as `.suco-restic-…`.
- If one file is damaged, the error names it. A person can get all others with `restic restore`.
- More than 1 GB needs `maxBytes`, and often more `timeoutSeconds`.
- A link stays a link, and can point to a place outside of the folder. As root, files also get back their owner.
