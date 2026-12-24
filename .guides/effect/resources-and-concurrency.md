# Resources and concurrency

- Acquire each handle with `Effect.acquireRelease` inside `Layer.effect`. The layer scope closes it.
- Start background loops with `Effect.forkScoped` inside the owning layer.
- Accept `signal` as a plain parameter in `Effect.tryPromise({ try: (signal) => ..., catch })`, and pass it to the I/O call.
- Set `concurrency` on `Effect.all` and `Effect.forEach` when items perform I/O.
- Set a timeout and a retry limit on remote calls. Retry only idempotent operations.
- Pair each durable table, queue, or cache with a retention rule.
- `BunRuntime.runMain` in `packages/cli/src/main.ts` interrupts the main fiber on SIGINT and SIGTERM, so finalizers run.
