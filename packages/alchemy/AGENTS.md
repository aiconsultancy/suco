# Alchemy

Makes abilities a part of an [Alchemy](https://alchemy.run) program.

- **Loads in a Worker.** All that a Worker imports from Suco must load there: no `bun:`
  modules, and no random value, timer or request while a module loads. `tests/worker.test.ts`
  loads the most important parts and refuses such calls. Add a new part there.
- **Optional.** People who use Suco only on their computer must not need `@alchemy.run/ai`.
