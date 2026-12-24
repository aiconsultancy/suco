import { Effect, Schema } from "effect";
import type { Diagnostic } from "psychoscript/effect";
import { Catalogue, type CatalogueContract } from "suco/catalogue";
import { RunLog } from "suco/runs";
import { contractOf, summaryOf } from "./describe.ts";

const LIMITS = { timeoutMs: 5_000, maxOutputBytes: 1_000_000 };

export class CodeFailed extends Schema.TaggedError<CodeFailed>()("CodeFailed", {
  kind: Schema.String,
  message: Schema.String,
  line: Schema.NullOr(Schema.Number),
  suggestions: Schema.String.pipe(Schema.Array, Schema.optionalKey),
}) {}

const codeFailure = (error: Diagnostic) =>
  CodeFailed.make({
    kind: error.kind,
    message:
      Buffer.byteLength(error.message) > LIMITS.maxOutputBytes
        ? "Error exceeds the output limit."
        : error.message,
    line: error.location?.line ?? null,
    ...(error.suggestions && { suggestions: error.suggestions }),
  });

export const readProgram = Effect.tryPromise({
  try: () => Bun.stdin.text(),
  catch: () =>
    codeFailure({ kind: "InputError", message: "Cannot read stdin." }),
});

// Rank names by the number of consecutive letter pairs they share.
const closest = (name: string, names: readonly string[]) => {
  const text = name.slice(0, 130).toLowerCase();
  const score = (candidate: string) => {
    let matches = 0;
    for (let i = 1; i < candidate.length; i++) {
      if (text.includes(candidate.slice(i - 1, i + 1))) {
        matches++;
      }
    }
    return matches / (candidate.length + text.length);
  };
  return names
    .map((candidate) => ({ candidate, score: score(candidate) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((item) => item.candidate);
};

const execute = Effect.fnUntraced(function* (
  catalogue: CatalogueContract,
  program: string,
) {
  const { Host, Runtime } = yield* Effect.promise(
    () => import("psychoscript/effect"),
  );
  const byName = new Map(catalogue.abilities.map((a) => [a.contract.name, a]));
  const names = [...byName.keys()];
  const tools = Host.namespace({
    keys: (path) => (path.length === 0 ? names : []),
    resolve: (path) => {
      const name = path.join(".");
      const found = byName.get(name);
      if (!found) {
        const suggestions = closest(name, names);
        return Host.missing(
          `Unknown ability ${name}. Try: ${suggestions.join(", ") || 'search("")'}`,
          suggestions,
          "AbilityNotFound",
        );
      }
      if (found.contract.effect === "destroys") {
        return Host.missing(
          `Call ${name} as its own tool so the user can approve it.`,
          [],
          "DestructiveAbility",
        );
      }
      const { invoke } = found;
      const call = ([input]: readonly unknown[]) =>
        invoke(input).pipe(
          Effect.mapError((e) =>
            e._tag === "AbilityFailed"
              ? e.error
              : { _tag: e._tag, ability: name, issue: e.issue },
          ),
        );
      return Host.fn(call, { type: "async" });
    },
  });
  const search = Host.fn(([query]: readonly unknown[]) => {
    if (!Schema.is(Schema.String)(query)) {
      return Effect.fail(Host.fail("InvalidQuery", 'Use search("words")'));
    }
    const describe = query.trim() ? contractOf : summaryOf;
    return catalogue.search(query).map(({ contract }) => describe(contract));
  });
  const runtime = Runtime.make({
    limits: LIMITS,
    globals: () => ({ tools, search, require: undefined }),
  });
  const script = runtime.compile(program);
  if (!script.ok) {
    return yield* codeFailure(script.error);
  }
  // Psychoscript permits imports of its own globals. Refuse them before any call.
  const load = script.value.source.nodes.find(
    (node) =>
      node.type === "ImportDeclaration" || node.type === "ImportExpression",
  );
  if (load) {
    return yield* CodeFailed.make({
      kind: "UnsupportedSyntax",
      message: "Imports and require are not available.",
      line: load.loc?.start.line ?? null,
    });
  }
  const result = yield* runtime.execute(script.value);
  if (!result.ok) {
    return yield* codeFailure(result.error);
  }
  if (result.truncated) {
    return yield* codeFailure({
      kind: "OutputLimit",
      message: `Output exceeds ${LIMITS.maxOutputBytes} bytes.`,
    });
  }
  return { value: result.value, ...(result.logs && { logs: result.logs }) };
});

export const makeCode = Effect.gen(function* () {
  const log = yield* RunLog;
  const catalogue = yield* Catalogue;
  return (program: string) => log.record("code", execute(catalogue, program));
});
