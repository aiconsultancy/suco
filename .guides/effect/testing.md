# Testing

- Use `bun:test`. Return `Effect.runPromise(...)`; a returned bare Effect never runs.
- Provide a fresh layer in each test. See `packages/core/tests/ability.test.ts`.
- Use `Layer.mock` for a partial fake. Do not use `mock.module`.
- Control time with `TestClock.layer()` and `TestClock.adjust(...)`. Do not use real timers.
- Coordinate fibers with `Deferred`, `Queue`, or `Latch`.
- Test SQLite and filesystem layers against temporary resources from `Effect.acquireRelease`.
- `tests/effect-fence.test.ts` proves that the lint rules still reject known defects. Add a case for each new rule.
