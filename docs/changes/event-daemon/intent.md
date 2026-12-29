---
status: accepted
author: Suco contributor
created: "2026-12-29"
approval:
  by: Project owner
  date: "2026-12-29"
work-items: []
---

# Intent: Run Suco abilities in response to events

## Problem and reason to act

Users want Suco to react to events without keeping an agent or terminal
open. Today a caller must start each run. Users should be able to reuse
the same ability for manual and unattended work.

## Affected users and systems

Linux and macOS users who run local automation, and authors who want to
add event sources without changing Suco core.

## Desired outcome and success measures

- Users can install, start, inspect, stop and remove a background service.
- A user can connect an event source to an existing ability or workflow
  and see the outcome in run history.
- Users can schedule an ability or workflow with the built-in `cron`
  service on Linux and macOS without installing a plugin.
- Authors can add services for MQTT, webhooks or system events using the
  same service contract as `cron`, without changing core.
- A service can operate with zero or more triggers. The daemon owns the
  triggers that match events to abilities. Abilities parse custom payloads.
- Users can inspect and stop a long-running ability while the service
  continues to receive events.
- An incoming event cannot select an arbitrary ability or grant permission
  to run it. The operator controls which actions can run unattended.

## Constraints and exclusions

Ship `cron` with the daemon. Keep other services and their dependencies
optional. Preserve existing ability contracts and effect labels. Defer
Windows support.
Defer a separate worker contract until there is a concrete need for
continuous work that neither emits events nor completes a run.

## Evidence and operating scope

Suco defines a [run](../../concepts.md) as one call with an outcome.
[Run history](../../history.md) records outcomes without retaining inputs
or outputs by default.

On macOS, run during the login session. On Linux, support unattended
operation before login when the operator enables lingering. Reload
configuration without interrupting accepted work.
