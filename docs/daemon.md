# Run abilities on events

Save this file as `~/.config/suco/daemon.yaml`. If `XDG_CONFIG_HOME` is
an absolute path, use `$XDG_CONFIG_HOME/suco/daemon.yaml` instead.

```yaml
services:
  clock:
    service: cron
    config:
      schedules:
        local:
          cron: "*/5 * * * *"
          timezone: UTC
triggers:
  check-local:
    service: clock
    event: tick
    match:
      schedule: local
    target: ping-host
    input:
      host: "127.0.0.1"
```

Run `suco daemon run` in a terminal. Every five minutes, `clock` emits
a `tick`. The trigger selects the `local` schedule and calls `ping-host`.
Use `suco daemon run --config <path>` for another YAML or JSONC file.

In another terminal, use `suco daemon status` to check readiness and
`suco daemon runs` to see active runs. `suco daemon cancel <run-id>` stops
one run. The service continues listening. See [run history](history.md)
for completed runs.

## Run in the background

Stop the foreground process first. Run `suco daemon install`, then
`suco daemon start`. On macOS the LaunchAgent runs in your login session.
On Linux, the systemd user manager can run before login if your account
has lingering enabled. Suco does not change that setting.

After editing the configuration, run `suco daemon restart`. This reloads
configuration in the same process. Active runs keep their original input
and target. If the new configuration cannot take over safely, the previous
configuration stays active. Use `suco daemon stop` to shut down and
`suco daemon remove` to remove the OS service definition.

If foreground shutdown exceeds its deadline, `suco daemon stop` exits
with an error. Cleanup continues. Run the command again after cleanup
finishes to stop the foreground process.

## Connect a service

`suco service list` shows installed types, including `cron`, even when
the daemon is stopped. `suco service add ./tools sample` copies
`services/sample/` from a local source into the `services/` directory
under the Suco configuration directory. You can also use a
[Git source](add.md). Adding a service does not start it.

Review the code before configuring it. A service runs as your user.
Each instance names a service type and supplies its `config`. You can
run an instance without triggers or connect several triggers to one event.

When writing a service, finish startup before emitting events. During
reload, Suco interrupts emissions from a replacement that is still
starting. After startup, emissions wait for the switch and are interrupted
if the reload fails.

Use `match` for exact field values and `input` for constants or field
references such as `$event.scheduledAt`. For a custom message format,
pass the body to an ability that parses it. The event cannot choose the
target. For a project ability, set `project` to its absolute directory
and [trust it first](trust.md). A target with the `destroys` effect
requires `allowDestroys: true` on that trigger.

After changing a project ability or its helpers, review and trust the
updated files, then run `suco daemon restart`. Until the reload succeeds,
the daemon refuses new runs of the changed ability.

By default a trigger skips a new event while its previous run is active.
Set `overlap: allow` to permit concurrent runs. Suco does not queue
events, retry failed runs or replay missed schedules.
