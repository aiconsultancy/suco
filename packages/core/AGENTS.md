# Core

What an ability is, its runs, its state, the catalogue and shared indexes. It uses no other
package of Suco.

- **Slices.** Each folder in `src/` is one. Another slice can import only its `index.ts` or
  `service.ts`, and only if `tests/architecture-policy.json` says so.
- **Portable.** Core also runs in a Cloudflare Worker, so it cannot use Bun or Node.
- **State with rules or history.** Model it as a Domain aggregate in its own slice, as
  `packages/core/src/runs` does. `packages/local` stores the result, and several processes
  can use the same file. So put each rule in the aggregate, decide inside the transaction,
  and keep nothing about it in memory.
