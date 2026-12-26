import { isBuiltin } from "node:module";
import { resolve, sep } from "node:path";
import { Effect } from "effect";
import type { Callable } from "suco/workflows";

/**
 * Where the files of Suco are. An ability can be a link, so its real path can be
 * anywhere else. In a compiled binary this is `//`, which no file starts with.
 */
const SUCO = resolve(import.meta.dir, "../../../..") + sep;

/** A specifier that is not a path. */
const PACKAGE = /^[^./]/u;

/** What the abilities in folders get from Suco. */
export interface Provided {
  /** What they can import, by specifier. */
  readonly modules: Readonly<Record<string, Effect.Effect<object>>>;
  /** The abilities of Suco, which a workflow can call. */
  readonly abilities: ReadonlyArray<Callable>;
  /** The names that they cannot have without a namespace. */
  readonly names: ReadonlySet<string>;
}

export const isProvided = ({ modules }: Provided, specifier: string) =>
  Object.hasOwn(modules, specifier);

/**
 * Give files outside this repository Suco's own modules. A second copy of
 * `effect` would have other services, and a folder has no `node_modules`.
 */
export const provideModules = Effect.fnUntraced(function* ({
  modules,
}: Provided) {
  // Load all of them first: after that, the plugin also answers Suco's imports.
  const loaded = yield* Effect.all(modules, { concurrency: "unbounded" });
  yield* Effect.sync(() => {
    Bun.plugin({
      name: "suco",
      setup: (build) => {
        // Bun can download a package that is missing, and run it.
        build.onResolve({ filter: PACKAGE }, ({ path, importer }) => {
          if (!importer.startsWith(SUCO) && !isBuiltin(path)) {
            throw new Error(`An ability cannot import the package ${path}`);
          }
          return undefined;
        });
        for (const [specifier, exports] of Object.entries(loaded)) {
          build.module(specifier, () => ({
            exports: { ...exports },
            loader: "object",
          }));
        }
      },
    });
  });
});

/** Run the file at `path`, and get what it exports. */
export const importFile = <E>(path: string, failed: (reason: string) => E) =>
  Effect.tryPromise({
    // oxlint-disable-next-line typescript/no-restricted-types -- without it, the type is `any`
    try: (): Promise<unknown> => import(path),
    // Bun puts several mistakes in one file together.
    catch: (cause) =>
      failed(
        cause instanceof AggregateError
          ? cause.errors.map(String).join("; ")
          : String(cause),
      ),
  });
