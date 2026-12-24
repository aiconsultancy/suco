# Core

What an ability is, its runs, its state, the catalogue, shared indexes and commands. It uses no other
package of Suco.

- **Slices.** Each folder in `src/` is one. Another slice can import only its `index.ts` or
  `service.ts`, and only if `tests/architecture.test.ts` says so.
- **Portable.** Core also runs in a Cloudflare Worker, so it cannot use Bun or Node.
- **State with rules or history.** Several processes can use the same file. So put each
  rule in the statement that changes a row, as `packages/local/src/internal/runs.ts` does
  for a run, and keep nothing about it in memory.
