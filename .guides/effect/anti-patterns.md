# Review checklist

Reject a change that contains one of these patterns:

- `Effect.run*` or `Layer.launch` outside `packages/cli/src/main.ts`, declared `hostBridges`, or tests.
- A service method that returns `Promise` or leaks requirements.
- `AsyncLocalStorage`, a `deps` bag, or module-level mutable state.
- `as` casts or `JSON.parse` on external data.
- `Effect.provide` inside slice code.
- A cause handler that swallows interruption.
- Unbounded concurrency, retries, or storage growth.
- A disabled lint rule or a policy exception without a stated reason.
