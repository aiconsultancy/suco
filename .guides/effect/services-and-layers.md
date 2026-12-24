# Services and layers

`packages/core/src/runs/service.ts` is the reference example.

- Define one `Context.Service` class per capability. The linter says which key it must have.
- Attach `static readonly layer`. Add `layerTest` only when tests need a separate fake.
- Yield dependencies while the layer is built. Methods must have `R = never`.
- Build the implementation with `Name.of({ ... })`. Write methods with `Effect.fn("Name.method")`.
- Expose an operation without arguments as a `readonly` Effect property.
- Keep in-memory state in a `Ref` that the layer creates.
- Compose slice layers only in `packages/cli/src/layer.ts`. Build a parameterised layer once and bind it to a constant.

To add a slice, create `index.ts` and the other root files that it needs, then say what the slice can use
in `CAN_USE` in `tests/architecture.test.ts`.
