# Configuration and logging

- Read configuration only in `packages/cli/src/config.ts`, or in the client of a provider, with `Config`. Do not read `process.env` anywhere.
- `Config.withDefault` covers missing values. An invalid value must fail layer construction.
- Read secrets with `Config.Redacted`. Unwrap them only at the call that needs them.
- Test configuration with `ConfigProvider.fromUnknown`. See `packages/cli/tests/config.test.ts`.
- Log with `Effect.logInfo` and related functions. Attach data with `Effect.annotateLogs`.
- `LOG_LEVEL` sets `References.MinimumLogLevel` in `packages/cli/src/layer.ts`.
- `Effect.fn("Name.method")` creates the tracing span for an operation.
