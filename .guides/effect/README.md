# Effect guides

Read only the guide that matches the task.

| Task                                     | Guide                                                        |
| ---------------------------------------- | ------------------------------------------------------------ |
| Add or compose a service                 | [services-and-layers.md](services-and-layers.md)             |
| Model or recover from a failure          | [errors.md](errors.md)                                       |
| Read configuration, log, or trace        | [config-and-logging.md](config-and-logging.md)               |
| Own a handle, fork, retry, or bound work | [resources-and-concurrency.md](resources-and-concurrency.md) |
| Write a test                             | [testing.md](testing.md)                                     |
| Review a change                          | [anti-patterns.md](anti-patterns.md)                         |
| Check versions and references            | [sources.md](sources.md)                                     |

## Source precedence

1. `AGENTS.md` in this repository.
2. `node_modules/effect/AGENTS.md`, then `node_modules/effect/ai-docs/src` and `node_modules/effect/src`.
3. `.local/effect`, cloned by `mise run effect-source`. Search it; never import it.
4. These guides.
5. External pages. Use `effect.website/docs/v4/` only.

## Effect 3 to 4

| Effect 3                           | Effect 4                                |
| ---------------------------------- | --------------------------------------- |
| `Context.Tag`, `Effect.Service`    | `Context.Service`                       |
| `Layer.scoped`                     | `Layer.effect`                          |
| `FiberRef`                         | `Context.Reference`                     |
| `Effect.catchAll`                  | `Effect.catch`                          |
| `Effect.fork`, `Effect.forkDaemon` | `Effect.forkChild`, `Effect.forkDetach` |
| `Effect.async`                     | `Effect.callback`                       |
| `Config.string`                    | `Config.String`                         |
| `Schema.TaggedErrorClass`          | `Schema.TaggedError`                    |
