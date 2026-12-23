# Configuration and logging

- Read configuration only in `src/config/index.ts`, with `Config`. Do not read `process.env` in `src/`.
- `Config.withDefault` covers missing values. An invalid value must fail layer construction.
- Read secrets with `Config.Redacted`. Unwrap them only at the call that needs them.
- Test configuration with `ConfigProvider.fromUnknown`. See `tests/config.test.ts`.
- Log with `Effect.logInfo` and related functions. Attach data with `Effect.annotateLogs`.
- `LOG_LEVEL` sets `References.MinimumLogLevel` in `src/app/layer.ts`.
- `Effect.fn("Name.method")` creates the tracing span for an operation.
