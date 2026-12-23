# Errors

- Declare expected failures with `Schema.TaggedError` in the slice `errors.ts`. Construct them with `.make(...)`.
- Include fields that identify the operation. Do not include secrets or full payloads.
- Translate third-party failures once, inside the layer that owns the client.
- Recover with `Effect.catchTag` or `Effect.catchTags`. Do not put `try/catch` around `yield*`.
- Do not turn a failed call into an empty result.
- At an outer fault barrier, keep interruption intact:

```ts
Effect.catchCauseIf((cause) => !Cause.hasInterruptsOnly(cause), handleFault);
```
