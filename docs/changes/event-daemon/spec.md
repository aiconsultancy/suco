---
from: intent.md
status: approved
created: "2026-12-29"
approval:
  by: Project owner
  date: "2026-12-29"
---

# Specification: Suco event daemon

## Ownership

The OS starts the daemon. The daemon supervises named service instances,
owns triggers and dispatches [abilities and workflows](../../concepts.md).

- A **service** owns resources, subscriptions and transport configuration.
  It can run without emitting events or knowing about any triggers.
- An **event** has a service instance, a declared type and a payload.
  The daemon identifies the source and checks the service's payload schema.
- A **trigger** is an operator rule. It selects a service and event type,
  optionally matches exact field values and maps fields or constants to
  the input of one fixed ability or workflow.
- An **ability** performs finite work. It handles custom formats, validation
  of business data and transformations. A composite can call other abilities.

## Requirements

### REQ-01: Manage the daemon

`suco daemon install`, `start`, `status`, `stop` and `remove` manage the
current user's daemon. `run` starts it in the foreground. Repeated operations
are idempotent. Status shows installation, running state, service readiness,
failures and active runs. Stop ends intake, stops active work and releases
resources within a bounded time. Report incomplete shutdown. Remove only
Suco's managed OS definition. Preserve configuration, abilities and history.
Reject unsupported platforms explicitly.

### REQ-02: Run services independently

Built-in `cron` and external services share a contract for configuration,
typed events, readiness and cleanup. The daemon starts each configured
service once, regardless of trigger count. Report `starting`, `ready`,
`failed`, `stopping` and `stopped`. Report readiness only after resources
are active. Release partial resources on failure. A failed service must
not stop unrelated services.

`cron` owns named schedules and emits a `tick` with the schedule name
and scheduled time. In v1 the daemon dispatches live events only. It does
not persist an event queue, replay missed ticks or automatically retry
a failed dispatch or run.

### REQ-03: Route live events

Reject unknown services, event types, targets and invalid static mappings
before dispatch. For each matching trigger, validate mapped input against
the target contract. Report invalid input without running that target.
Other matching triggers proceed independently. Zero matches start zero runs.
Do not evaluate expressions or run arbitrary code in mappings.

For example, an external RabbitMQ service would configure its exchange,
queue and routing key, then emit `message` events. A trigger could pass
`$event.body` to `process-order-message` as `payload`. The ability would
parse the lines, validate orders and call the import ability. The service
owns broker acknowledgements. Emitting an event does not prove a successful
import. Broker delivery guarantees are outside this release.

### REQ-04: Control unattended execution

Only the operator can configure services, targets, projects and permissions.
Event data cannot change them. Preserve effect labels and enforce
[project trust](../../trust.md) before execution. Refuse changed or
untrusted project code. Do not load external services from a project.

### REQ-05: Record and isolate runs

Each admitted trigger match starts a distinct run. Record outcomes and
nested calls in [run history](../../history.md). Keep input and output
private by default. An ability failure or cancellation does not restart
the service, disable the trigger or cancel other runs.

### REQ-06: Inspect and cancel work

`suco daemon runs` lists IDs, start times, services, triggers and targets.
`suco daemon cancel <runId>` interrupts that run and its active steps.
Report the outcome only after termination. Unknown or finished IDs return
a clear result without affecting other work.

### REQ-07: Reload configuration without dropping work

`suco daemon restart` reloads configuration in the running daemon without
replacing the process or interrupting active runs.
Validate the entire candidate before switching. If validation fails or a
replacement service cannot take over safely, report the reason and keep
the previous configuration active. Do not fall back to stopping the daemon.

Keep unchanged services listening. Route each event through one configuration,
with no gap or duplicate dispatch at the switch. Work already accepted keeps
its original inputs and target, even if its trigger is removed. Active runs
keep their IDs, remain cancellable and count towards overlap checks for the
same trigger. Release old resources only when no work needs them.

### REQ-08: Add and list services

`suco service add <source> <name>` installs one service from a local
folder or Git repository, following [Suco's source syntax](../../add.md).
It copies files without executing code, overwriting local changes or
replacing built-in `cron`. Installation does not enable a service, edit
the daemon configuration or start the daemon.

`suco service list` lists built-in and installed service types by name and
origin, including those without configured instances. It works while the
daemon is stopped and does not execute plugin code. `suco daemon status`
reports the state of configured instances.

## Acceptance examples

1. Install twice, start, inspect, stop twice and remove on each supported
   OS. The second install and stop change nothing. History remains readable.
2. A service with no triggers starts, reports ready and cleans up on stop.
   A second service fails to start and releases its partial resources.
3. Two triggers match the same cron tick. One schedule produces two runs
   with distinct IDs. A trigger for another schedule does not fire.
4. Cancel a long run. The next tick starts another run without restarting
   cron. Repeat with a failed run. Verify that neither run retries and
   inspect both outcomes in `inspect-runs`.
5. A test service emits a multiline body. The target receives it unchanged.
   A malformed mapping fails only its own dispatch. A payload naming a
   different ability cannot change the target.
6. Refuse a modified project ability and a destructive target without
   explicit permission. Do not execute either.
7. Restart after missed ticks. Only future ticks start runs.
8. Lock the screen on either platform. While the machine stays awake,
   a scheduled tick still starts a run. Sleep can suspend execution.
9. With Linux lingering enabled and Suco configured to start automatically,
   verify a tick before the first login and another after the last logout.
   Removing Suco leaves the account's lingering setting unchanged.

10. Start a long run, change its trigger and run `suco daemon restart`. The same
    run remains visible and finishes once. A tick while it runs is skipped
    by default. The next eligible tick uses the new mapping exactly once.
11. Reload invalid configuration or a replacement that cannot start safely.
    The command fails, the old service still handles events and the active
    run remains cancellable.

12. With the daemon stopped, add a service from a fixture repository.
    List `cron` and the newly installed service. Neither command runs the
    module. A second add preserves local edits. An attempt to replace
    `cron` fails.

## Approved defaults

- macOS: use a `launchd` LaunchAgent. Start at login and stop at logout.
- Linux: use an enabled `systemd --user` unit. With lingering enabled,
  the user manager starts at boot and stays active after the last logout.
  Otherwise, expect it to start at login and stop after the last session
  ends. Report lingering in `status`. Leave this account-wide setting
  under operator control.
- On Linux and macOS, use `$XDG_CONFIG_HOME/suco` when `XDG_CONFIG_HOME`
  is an absolute path. Otherwise use `~/.config/suco`. Read `daemon.yaml`
  from this directory by default. Support YAML or JSONC and a file path
  override. Overriding the file does not change service discovery.
- Require `allowDestroys: true` per destructive trigger. Require an explicit
  project path and prior trust for project abilities.
- Discover external services under `services/<name>/` in the same XDG
  configuration directory, e.g. `~/.config/suco/services/rabbitmq/`.
  Load only services explicitly named in the daemon configuration.
  Reserve `cron` for the built-in service.
- Use `daemon:<trigger>` as the history session and one trace per event.
  Record interrupted runs as `failed` with reason `interrupted`.
- Skip overlapping runs by default, with `overlap: allow` per trigger.
- Use a user-only Unix socket in a private state directory for local control.

## Exclusions

Windows, a separate worker abstraction, remote administration, durable
replay and implementations of RabbitMQ, MQTT, HTTP or system event services.
