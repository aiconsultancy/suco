---
from: spec.md
status: approved
created: "2026-12-29"
approval:
  by: Project owner
  date: "2026-12-29"
work-items: []
---

# Delivery: Suco event daemon

## Outcome and scope

Ship a local event daemon for Linux and macOS that runs named services
(including built-in `cron` and operator-installed external services), routes
live events through operator triggers to existing abilities and workflows,
records outcomes in `history.sqlite`, supports active run inspection and
cancellation, and reloads configuration in place via `suco daemon restart`
without dropping active work.

- **Included requirements:** `REQ-01`, `REQ-02`, `REQ-03`, `REQ-04`, `REQ-05`,
  `REQ-06`, `REQ-07`, `REQ-08` (and all approved defaults in `spec.md`).
- **Exclusions:** Windows support, separate worker abstraction, remote
  administration, durable event queue/replay, automatic retries, and built-in
  implementations of RabbitMQ, MQTT, HTTP, or system event services.

## Implementation approach

### Core boundaries and package ownership

Core investment goes to the portable service contract (`packages/core/src/services`)
and the daemon supervision/routing/hot-reload engine (`packages/daemon`).
Supporting OS service wrappers and CLI wiring stay thin and reuse Suco's
existing primitives (`Cron`, `Yaml`/`Jsonc`, `RunLog`, `Catalogue`,
`packages/library` loader/trust, `suco/commands`, `localStatesLayer`).

```text
┌──────────────────────────┐        ┌────────────────────────┐        ┌────────────────────────┐
│ packages/cli (lazy load) │        │   OS Service Manager   │        │     XDG Config Dir     │
│ daemon / service list    │        │ systemd user / launchd │        │ daemon.yaml / services │
└──────────────────────────┘        └────────────────────────┘        └────────────────────────┘
              │                                  │                                 │
              │IPC socket                        │supervises                       │reads
              ▼                                  ▼                                 ▼
┌────────────────────────────────────────────────────────────┐        ┌────────────────────────┐
│      packages/daemon (supervisor, router, cron, IPC)       │ loads  │    packages/library    │
│   generation Ref, overlap skip, active runs, hot reload    │◀───────│  loadService / trust   │
│                                                            │        │ single dynamic loader  │
└────────────────────────────────────────────────────────────┘        └────────────────────────┘
              │                                 │
              │contract                         │dispatches
              ▼                                 ▼
┌──────────────────────────┐      ┌──────────────────────────┐        ┌────────────────────────┐
│  packages/core/services  │      │    packages/core/runs    │ writes │     packages/local     │
│  portable EventService   │      │ RunId / RunLog / Effect  │───────▶│ history / state SQLite │
└──────────────────────────┘      └──────────────────────────┘        └────────────────────────┘
```

- `packages/core/src/services` stays portable (zero Bun/Node imports; covered by `tsconfig.portable.json`).
- `packages/library/src/internal/modules.ts` remains the sole dynamic `import()` loader (`tests/architecture.test.ts`).
- `packages/cli` remains the sole composition root and lazy-loads daemon code with `import()` to protect CLI start time.

### Key technical decisions verified against current source

1. **Portable service contract (`packages/core/src/services`, export `suco/services`, `REQ-02`):**
   - Mirror `Ability` in `packages/core/src/ability/service.ts`:
     `EventService(name, { description, config, events })` with `.implement(start)`.
   - `start(config, runtime)` runs inside a per-instance `Scope.Scope`:
     acquires resources via `Effect.acquireRelease`, forks long-lived loops
     with `Effect.forkScoped`, and returns once resources are active.
   - `runtime` exposes `{ emit(type, payload), fail(reason) }`.
   - Returning from `start` transitions the instance `starting -> ready`;
     any error/defect during `start` closes the instance `Scope` immediately
     (releasing partial resources) and sets `failed` without affecting other
     services. A service with zero triggers still starts, reports `ready`, and
     cleans up on stop.

2. **Correlated run IDs without changing `history.sqlite` (`packages/core/src/runs`, `REQ-05`, `REQ-06`):**
   - `recordWith` in `packages/core/src/runs/service.ts` currently mints a
     private UUIDv7 inside `RunLog.record`.
   - Add a `Context.Reference<Option.Option<RunId>>` (`withRunId`) used by
     `recordWith` only when `CurrentRun` is `None` (root runs).
   - Daemon mints a UUIDv7 `RunId` before forking a run fiber and provides it
     via `withRunId(runId)`, so `suco daemon runs`, `suco daemon cancel <runId>`,
     and `inspect-runs` share one ID with zero SQLite schema change.
   - Tag runs via `CurrentCaller` with `session: "daemon:<trigger>"` and
     `trace: <eventId>` (one UUIDv7 per emitted event). Fiber interruption
     already records `status: "failed"`, `reason: "interrupted"` in `RunLog`.

3. **XDG config and external services (`REQ-02`, `REQ-04`, `REQ-08`):**
   - Resolve config directory on **both** Linux and macOS as
     `$XDG_CONFIG_HOME/suco` when `XDG_CONFIG_HOME` is an absolute path, else
     `~/.config/suco` (keep `packages/cli/src/secrets.ts` unchanged so existing
     macOS `secrets.env` behavior does not regress).
   - Default config file: `<configDir>/daemon.yaml`; accept YAML (`Yaml.parse`)
     or JSONC (`Jsonc.parse` with trailing commas, matching
     `packages/workflows/src/service.ts`) and a `--config <path>` override.
   - Discover external services only under `<configDir>/services/<name>/service.ts`,
     regardless of `--config` override. Never load services from a project
     folder. Load only services explicitly named in config; reserve `cron` for
     the built-in service.
   - Extend `packages/library` with `loadService` reusing `provideModules`
     (adding `suco/services`), `importFile` and `digestOf`. Isolate each
     revision's relative imports, including unchanged entry files whose
     helpers changed.

4. **Built-in `cron` service (`packages/daemon/src/internal/cron.ts`, `REQ-02`):**
   - Implements the exact `suco/services` contract.
   - Uses `Cron.parse` / `Cron.next` from `effect` (verified in `effect@4.2.2`),
     `DateTime.now`, `DateTime.zoneMakeNamed` for optional IANA timezones, and
     `Effect.sleep` (deterministic under `TestClock`, compliant with Oxlint's
     `Date`/`setTimeout` bans).
   - Owns named schedules and emits `tick` with `{ schedule, scheduledAt }`.
     Computes each next tick strictly after current `DateTime.now` — never
     replays missed ticks.

5. **Static trigger validation, routing, and unattended guards (`REQ-03`, `REQ-04`, `REQ-05`):**
   - Strict schema decoding (`onExcessProperty: "error"`, `errors: "all"`).
   - Validate before dispatch: service exists, event type declared on service,
     target ability/workflow exists, `match` fields exist on event schema,
     `input` values use only constants or `"$event.<path>"` references
     (`"$$event."` escapes literal `"$event."`, no expressions or code).
   - Enforce `allowDestroys: true` when resolved `target.contract.effect === "destroys"`.
   - For triggers with explicit `project: <absPath>`, load trusted project
     abilities using `projectOf(projectPath)` + `trustedFolders` +
     `localStatesLayer(stateDir, projectPath)` (generalizing
     `packages/cli/src/abilities.ts` so `process.cwd()` is never mutated).
     Re-check project digest before each unattended dispatch; refuse modified
     or untrusted code without running it.
   - At event dispatch: check `match` exact equality; apply default
     `overlap: "skip"` (or `"allow"`) against active runs for the same trigger
     name across all generations; map input; validate via `BoundAbility.invoke`;
     isolate malformed mappings or ability errors to that single trigger/run.

6. **Hot reload (`suco daemon restart`) handover and rollback (`REQ-07`):**
   - Serialize reloads with `Semaphore(1)`.
   - **Validate & stage:** parse and validate the full candidate config, load
     candidate services and base/per-project catalogues into a candidate
     `catalogueScope`, and diff service instances by
     `(instanceName, serviceType, canonicalConfigJson, serviceDigest)`.
   - **Keep unchanged:** unchanged service instances continue listening with no
     restart or gap.
   - **Stage new/changed:** start each added or changed service instance in a
     staging `Scope` and wait for `ready` within a bounded timeout.
     Interrupt emissions during staged startup. After startup, wait for
     commit before acknowledging an event. Interrupt it on rollback.
   - **Safe rollback:** if config validation, trust check, catalogue load, or
     any staged service startup fails (including port/resource conflicts with
     the active instance), close all staged service scopes and the candidate
     `catalogueScope`, leave the active generation untouched, and return
     `DaemonReloadFailed`. Never stop the daemon.
   - **Atomic commit:** swap `activeGeneration` `Ref` from `G` to `G+1` in one
     step — opening staged service gates to `G+1` and closing replaced/removed
     service gates so every event routes through exactly one generation with no
     gap or duplicate dispatch.
   - **Deferred resource release:** close replaced/removed service scopes after
     commit. Ref-count generation `G`'s `catalogueScope` by its active runs:
     in-flight runs keep their `runId`, original target/input, cancellability,
     and trigger overlap accounting; `G`'s `catalogueScope` closes immediately
     if zero runs remain, or in the finalizer of `G`'s last run.

7. **Active runs, cancellation, local IPC, and CLI (`REQ-01`, `REQ-06`, `REQ-07`):**
   - Active run table in `Ref<Map<RunId, ActiveRun>>`. `cancel(runId)` calls
     `Fiber.interrupt(fiber)` and awaits fiber exit before returning so the
     recorded outcome is final; unknown or finished IDs return a clear non-error
     status (`not_found` / `already_finished`).
   - Local IPC over user-only Unix socket (`<stateDir>/daemon.sock`, dir `0700`,
     socket `0600`) using `@effect/platform-bun/BunSocketServer` + `BunSocket`
     with Schema-validated NDJSON messages (`status`, `runs`, `cancel`,
     `reload`, `stop`). Probe before unlinking a stale socket so a live daemon
     is never clobbered.
   - `suco service add <source> <name>` reuses the library's local and
     Git source handling. Copy `services/<name>/` into the XDG services
     directory. Reject paths outside the source or destination, symlinks,
     reserved names and existing destinations. Do not import the module
     or change the daemon configuration.
   - `suco service list` (`REQ-08`) lists built-in `cron` and installed
     service types by name and origin using directory discovery only.
   - Map `suco daemon restart` to the internal `reload` request.
   - Add `suco daemon <install|start|status|stop|remove|run|runs|cancel|restart>`
     in `packages/cli/src/cli.ts`, lazy-loaded via
     `import("./daemon.ts")`.

8. **OS service management (`packages/daemon/src/internal/os-service.ts`, `REQ-01`):**
   - All OS commands run via `makeExecute` (`suco/commands`, testable with mock
     `ChildProcessSpawner`). Reject non-Linux/macOS explicitly.
   - **Linux (`systemd --user`):** manage `~/.config/systemd/user/suco-daemon.service`
     (respecting `XDG_CONFIG_HOME`), `daemon-reload`, `enable`/`start`/`stop`/`disable`,
     read-only `loginctl show-user <user> -p Linger --value` reported in `status`
     without modifying lingering; `remove` deletes only Suco's unit file.
   - **macOS (`launchd`):** manage `~/Library/LaunchAgents/suco.daemon.plist`
     (label `suco.daemon`, `RunAtLoad`, `KeepAlive.SuccessfulExit = false`,
     symlink/ownership checks matching `abilities/launchd/_launchd/service.ts`),
     `plutil -lint`, `launchctl bootstrap`/`bootout`/`list` in `Aqua` GUI
     session; `remove` deletes only Suco's plist.
   - Close intake before stopping. Coordinate with reload and account for
     admitted events before interrupting runs and closing service scopes.
     Use one deadline (default 10s) across all phases. Concurrent callers
     share the result. After timeout, report success only when cleanup ends.

### Bounded files

- **Modify:** `package.json` (`exports`), `tests/architecture.test.ts` (`SERVICES`, `DAEMON`),
  `packages/core/src/runs/{index,service}.ts` (`withRunId`),
  `packages/library/src/{index,service,errors}.ts` + `internal/modules.ts`,
  `packages/cli/src/{cli,abilities}.ts`,
  `docs/{README,commands,concepts,settings,schedule}.md`.
- **Create:** `packages/core/src/services/{index,service,schemas,errors}.ts`,
  `packages/daemon/src/{index,service,schemas,errors}.ts`,
  `packages/daemon/src/internal/{paths,config,cron,router,supervisor,ipc,os-service}.ts`,
  `packages/cli/src/daemon.ts`,
  `docs/daemon.md`,
  tests under `packages/core/tests/`, `packages/library/tests/`,
  `packages/daemon/tests/`, `packages/cli/tests/`.

### Implementation sequence (PR-sized increments)

Each increment keeps `main` green and respects `AGENTS.md`'s 400–600 non-test
LOC PR guideline (can ship as 3 stacked/sequential PRs or 1 branch verified at
each step):

1. **Step 1 — Contracts, loader & `RunId` correlation (PR 1 target):**
   `packages/core/src/services`, `packages/core/src/runs` (`withRunId`),
   `packages/library` (`loadService` + project-path helper), `package.json`,
   `tests/architecture.test.ts`, and unit tests.
2. **Step 2 — Daemon engine, `cron`, routing, trust & hot reload (PR 2 target):**
   `packages/daemon/src/{schemas,errors,service,index}.ts` and
   `internal/{paths,config,cron,router,supervisor}.ts` with `TestClock` and
   temp-SQLite/temp-project tests covering Examples 2–7, 10–11.
3. **Step 3 — Local IPC, OS service managers, CLI & docs (PR 3 target):**
   `internal/{ipc,os-service}.ts`, `packages/cli/src/{daemon,cli}.ts`,
   Linux/macOS mocked supervisor tests (Example 1), live foreground IPC tests,
   and documentation updates (`docs/daemon.md` + cross-links).

## Acceptance criteria

- [ ] **AC-01 (`REQ-01`, Ex 1):** `suco daemon install`, `start`, `status`,
      `stop`, `remove` work idempotently on Linux (`systemd --user`) and macOS
      (`launchd` LaunchAgent) via mocked OS command harnesses; Windows fails
      explicitly; `status` reports Linux lingering read-only; `remove` deletes
      only Suco's unit/plist and preserves config, abilities, history, and
      lingering.
- [ ] **AC-02 (`REQ-02`, Ex 2, 7):** Built-in `cron` and an external test
      service share `suco/services`; a zero-trigger service reaches `ready` and
      cleans up on stop; a failing service releases partial resources without
      stopping healthy services; missed ticks across downtime are not replayed.
- [ ] **AC-03 (`REQ-03`, Ex 3, 5):** One `cron` tick matching two triggers
      starts two distinct runs while non-matching triggers stay idle; multiline
      `$event.*` payloads pass unchanged; malformed mapping fails only its own
      dispatch; payload cannot change the target ability.
- [ ] **AC-04 (`REQ-04`, Ex 6):** Destructive targets without
      `allowDestroys: true` are rejected; untrusted or modified project
      abilities are refused before execution; project directories never load
      external services.
- [ ] **AC-05 (`REQ-05`, `REQ-06`, Ex 4):** `suco daemon runs` lists active
      runs; `suco daemon cancel <runId>` waits for termination and records
      `failed`/`interrupted` in `history.sqlite` with `session: "daemon:<trigger>"`
      and per-event `trace`; next tick runs normally without restarting `cron`;
      unknown/finished IDs return a clear non-destructive result; inputs/outputs
      stay private by default.
- [ ] **AC-08 (`REQ-08`, Ex 12):** With the daemon stopped, add and list a
      fixture from local and Git sources without executing it. Verify that
      `cron` and local edits cannot be overwritten.
- [ ] **AC-06 (`REQ-07`, Ex 10, 11):** `suco daemon restart` reloads valid
      config in place, keeps unchanged services listening, preserves active
      runs (visibility, ID, cancellability, default `skip` overlap), switches
      events atomically without gap/duplication, releases old catalogue scopes
      only when active runs finish, and rolls back cleanly without stopping the
      daemon on invalid config or failing replacement services.
- [ ] **AC-07 (Repo quality & docs):** `make check`, `make typecheck-tsc`,
      `tests/architecture.test.ts`, `tests/effect-fence.test.ts`, `check-docs`,
      and `docs/daemon.md` + `docs/{README,commands,concepts,settings,schedule}.md`
      all pass cleanly.

## Verification

- **Worktree setup:** Run `make deps` in the repository root.
- **Automated suite & gates:**
  - `make check` (`effect-tsgo tsrs --noEmit` across all `tsconfig*.json`
    including `tsconfig.portable.json`, `effect-tsgo oxlint`, `oxfmt --check`,
    `bun test` including `tests/architecture.test.ts` and
    `tests/effect-fence.test.ts`).
  - `make typecheck-tsc` (TypeScript 7 fallback check).
  - Targeted tests: `bun test packages/core/tests/services.test.ts`,
    `packages/library/tests/services.test.ts`,
    `packages/daemon/tests/{cron,router,supervisor,reload,ipc,os-service}.test.ts`,
    `packages/cli/tests/daemon.test.ts`.
  - Docs check: `bun packages/cli/src/main.ts run check-docs` (with `SUCO_DATA=memory`).
- **Live foreground verification (isolated temp dir, no user config/services touched):**
  - Run `SUCO_DATA=<tmp>/state XDG_CONFIG_HOME=<tmp>/config suco daemon run --config <tmp>/daemon.yaml`
    against a temp config and test ability; exercise `suco daemon status`,
    `suco daemon runs`, `suco daemon cancel <id>`, `suco daemon restart`
    (valid + invalid rollback), `suco run inspect-runs`, and `SIGTERM` shutdown.
- **Host-dependent manual verification (not runnable in automated Linux CI):**
  - Ex 8 (screen lock awake behavior on Linux/macOS), Ex 9 (real Linux
    `loginctl enable-linger` boot/logout test), and live macOS `launchd`
    LaunchAgent execution require manual verification on real user sessions
    (documented as explicit verification steps in `docs/daemon.md`; automated
    tests cover `systemd`/`launchctl`/`plutil`/`loginctl` command invocations
    and plist/unit generation via mocked `ChildProcessSpawner`).

## Dependencies, risks, and release conditions

- **Prerequisites:** Run `make deps` in worktree before implementation; zero
  new npm dependencies required (`effect`, `effect/encoding`, `Cron`,
  `@effect/platform-bun`, `bun:sqlite` are already pinned in `package.json`).
- **Risks & mitigations:**
  - _Exclusive resource handover on `suco daemon restart`:_ Staging a
    replacement service before switching ensures lossless rollback, so a
    replacement that binds the same exclusive port as the active instance will
    fail safely and keep the old service running rather than dropping both.
    Documented as the safe-handover contract (`REQ-07`).
  - _Unix socket path limit (`sun_path` ~104 bytes on macOS):_ Validate length
    explicitly and fail with an actionable error pointing to `SUCO_DATA` /
    `--socket` override.
  - _macOS `launchd` parity on Linux dev host:_ Mitigate by reusing Suco's
    existing `launchd` plist/command semantics (`abilities/launchd/_launchd/service.ts`)
    and comprehensive mocked `ChildProcessSpawner` tests; flag live Mac smoke
    test before release.
  - _CLI start-time regression:_ Lazy-load `packages/cli/src/daemon.ts` via
    `import()` inside `daemon` and `service` subcommand handlers (`packages/cli/AGENTS.md`).
- **Release conditions:** Owner approves `delivery.md` and subsequent tasks;
  all checks green; Effect AF review and independent thermo-nuclear code
  quality review completed before merge (`AGENTS.md`).

## Tasks

Task files (`task-01-*.md`, etc.) will be refined and linked here once
`delivery.md` is approved.
