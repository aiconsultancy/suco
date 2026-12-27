# launchd

Suco does not have these abilities built in. Add them first:

```sh
suco add launchd
```

These abilities work with the services of the user of a Mac.
[launchd](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html)
is the part of macOS that starts programs at set times, at the login or always.

**Nobody has tested them on a real Mac yet.** They follow the manual pages of Apple, and their tests use
imitations of `launchctl` and `plutil`. Try them first with a service that is not important. If something is
wrong, [open an issue](https://github.com/aiconsultancy/suco/issues).

| Ability                  | What it does                                                          |
| ------------------------ | --------------------------------------------------------------------- |
| `read-launchd-services`  | Lists the services of the user, if they run, and their last exit code |
| `read-launchd-log`       | Reads the end of the log of a service                                 |
| `ensure-launchd-service` | Makes sure that a service of Suco is there and is loaded              |
| `remove-launchd-service` | Stops a service of Suco, and deletes its definition                   |

- **Suco reads only `~/Library/LaunchAgents`.** It does not see the services of the system, of all users or of an app.
- **Suco changes only services that it made.** Their label is `suco.` and then small letters, digits, `.` or `-`.
  The names that start with `suco.` belong to Suco, so do not use them for your own files.
- **Do not change the same service with two calls at the same time.** Suco does not stop the second one.
- **Run Suco in the session of the user at the screen**, for example in Terminal or from an app. Over SSH and on
  another system than macOS, each ability fails with `LaunchdFailed`.

## See what is there

```sh
suco run read-launchd-services
```

```json
{
  "services": [
    {
      "label": "suco.backup",
      "file": "/Users/ana/Library/LaunchAgents/suco.backup.plist",
      "command": ["/Users/ana/bin/backup", "--quiet"],
      "loaded": true,
      "lastExitCode": 78
    }
  ]
}
```

- A service that runs now has a `pid`. One that waits for its time has none.
- `lastExitCode` is negative if a signal stopped the program, such as `-15`. It is also 0 if the service has
  not run yet.
- A service that is not `loaded` does not start.
- `command` is null if the definition names no program, or if Suco cannot read it. Then `problem` says why.

## Run a program at set times

```sh
suco run ensure-launchd-service --input - <<'JSON'
{
  "label": "suco.backup",
  "command": ["/Users/ana/bin/backup", "--quiet"],
  "at": [{ "Hour": 3, "Minute": 30 }]
}
JSON
```

Say when the program starts with one or more of these:

| Input          | When it starts                                                                      |
| -------------- | ----------------------------------------------------------------------------------- |
| `at`           | At these times. The names are those of `StartCalendarInterval` in launchd           |
| `everySeconds` | Again and again, with this time between two starts                                  |
| `atLogin`      | Now, and at each login                                                              |
| `keepRunning`  | Now, and each time that it ends. Launchd starts it not more than once in 10 seconds |

- **A part of `at` that is not there means each one.** `{ "Minute": 0 }` is each hour. With both `Day` and `Weekday`, the
  program starts if one of the two is right: `{ "Minute": 0, "Hour": 9, "Day": 1, "Weekday": 1 }` is the first day of the
  month, and also each Monday.
- **If the Mac sleeps** at a time of `at`, launchd starts the program when the Mac wakes up. It does that only once, also if
  the Mac missed more than one time.
- **`everySeconds` leaves out a start** while the Mac sleeps, or while the program still runs.
- There is no shell, and `PATH` is short. For another one, start the program with `env`:
  `["/usr/bin/env", "PATH=/opt/homebrew/bin:/usr/bin:/bin", "backup"]`.
- **Never put a key in `command`.** Other users can see the arguments of a program. Let the program read the key from the
  keychain, or from a file that only you can read.
- All that the program prints goes to `~/Library/Logs/<label>.log`. Nothing makes this file shorter.

The second call with the same input changes nothing, and `changed` is `false`. With another input, Suco replaces the
definition and loads it again, which stops a program that runs. So the effect is `destroys`, and your agent can ask you
first.

- If launchd refuses the new definition, Suco puts the old one back, looks at the result, and says both in the error.
- If launchd took the new definition, but Suco cannot see the service then, the new definition stays, and the error is
  `LaunchdUncertain`.
- After `LaunchdFailed`, all is as it was. After `LaunchdUncertain`, look at the service first: a change has started,
  and Suco does not know if launchd did all of it.
- If somebody turned the service off, Suco does not turn it on. The error has the command for that.

## Find out why it fails

```sh
suco run read-launchd-log --input '{"label":"suco.backup","lines":20}'
```

This works with each service in `~/Library/LaunchAgents` whose definition names a file for its output. If it has a file of
its own for errors, you get that one. You get not more than the last 64 KB. `truncated` is true if the file has more
before that.

Suco hides the passwords, tokens and keys that it finds in the log. [It cannot find all](write.md#hide-what-is-private-in-a-text), so do
not share the log.

## Remove a service

```sh
suco run remove-launchd-service --input '{"label":"suco.backup"}'
```

The program and its log stay.
