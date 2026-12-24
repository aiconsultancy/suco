import { Console, Effect, Option, Runtime, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { Catalogue } from "suco/catalogue";
import { version } from "suco/package.json";
import {
  addOwnAbilities,
  shareProjectAbilities,
  trustProjectAbilities,
} from "./abilities.ts";
import { contractOf, summaryOf } from "./describe.ts";
import { appLayer } from "./layer.ts";

const Printable = Schema.fromJsonString(Schema.Unknown, { space: 2 });

const print = (value: unknown) =>
  Schema.encodeEffect(Printable)(value).pipe(
    Effect.orDie,
    Effect.flatMap(Console.log),
  );

/** The failure is already on stderr, so the runtime only sets the exit code. */
class CommandFailed extends Schema.TaggedError<CommandFailed>()(
  "CommandFailed",
  {},
) {
  override readonly [Runtime.errorReported] = false;
}

class AbilityHasNoState extends Schema.TaggedError<AbilityHasNoState>()(
  "AbilityHasNoState",
  { ability: Schema.String },
) {}

const reportFailure = (failure: { readonly _tag: string }) =>
  Schema.encodeEffect(Printable)(failure).pipe(
    Effect.orDie,
    Effect.flatMap(Console.error),
    Effect.andThen(Effect.fail(CommandFailed.make())),
  );

const ability = Argument.String("ability").pipe(
  Argument.withDescription("The ability's name"),
);

const list = Command.make(
  "list",
  { query: Argument.String("query").pipe(Argument.variadic()) },
  Effect.fn(function* ({ query }) {
    const catalogue = yield* Catalogue;
    yield* print(
      catalogue
        .search(query.join(" "))
        .map(({ contract }) => summaryOf(contract)),
    );
  }),
).pipe(
  Command.withDescription("List abilities that match every word"),
  Command.provide(appLayer),
);

const show = Command.make(
  "show",
  { ability },
  Effect.fn(
    function* (args) {
      const catalogue = yield* Catalogue;
      const { contract } = yield* catalogue.get(args.ability);
      yield* print(contractOf(contract));
    },
    Effect.catchTag("AbilityNotFound", reportFailure),
  ),
).pipe(
  Command.withDescription(
    "Show an ability's Schemas and the abilities it uses",
  ),
  Command.provide(appLayer),
);

const run = Command.make(
  "run",
  {
    ability,
    input: Flag.String("input").pipe(
      Flag.withDescription("The ability's input, as JSON"),
      Flag.withSchema(Schema.fromJsonString(Schema.Json)),
      Flag.withDefault({}),
    ),
  },
  Effect.fn(
    function* (args) {
      const catalogue = yield* Catalogue;
      const found = yield* catalogue.get(args.ability);
      yield* print(yield* found.invoke(args.input));
    },
    Effect.catchTag(
      ["AbilityNotFound", "InvalidAbilityInput", "AbilityFailed"],
      reportFailure,
    ),
  ),
).pipe(
  Command.withDescription("Run an ability and print its output as JSON"),
  Command.provide(appLayer),
);

const state = Command.make(
  "state",
  {
    ability,
    clear: Flag.Boolean("clear").pipe(
      Flag.withDescription("Forget what the ability remembers"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(
    function* (args) {
      const catalogue = yield* Catalogue;
      const found = yield* catalogue.get(args.ability);
      const [state] = Option.toArray(found.state);
      const hasResults = found.contract.keepResults >= 1;
      if (args.clear) {
        yield* state?.clear ?? Effect.void;
        yield* found.results.clear;
      }
      const results = yield* found.results.stored;
      if (
        state === undefined &&
        !hasResults &&
        results.length === 0 &&
        !args.clear
      ) {
        return yield* AbilityHasNoState.make({ ability: args.ability });
      }
      yield* print({
        ...(state && {
          scope: state.scope,
          state: Option.getOrNull(yield* state.stored),
        }),
        ...((hasResults || results.length > 0) && { results }),
      });
    },
    Effect.catchTag(
      ["AbilityNotFound", "AbilityHasNoState", "StateUnavailable"],
      reportFailure,
    ),
  ),
).pipe(
  Command.withDescription("Show or clear what an ability remembers here"),
  Command.provide(appLayer),
);

const add = Command.make(
  "add",
  {
    source: Argument.String("source").pipe(
      Argument.withDescription(
        "owner/repo on GitHub, a Git URL or a path; end with #<branch, tag or commit> to choose one",
      ),
    ),
    abilities: Argument.String("ability").pipe(
      Argument.withDescription("The abilities to add. Without any: all"),
      Argument.variadic(),
    ),
  },
  Effect.fn(
    function* ({ source, abilities }) {
      yield* print(yield* addOwnAbilities(source, abilities));
    },
    Effect.catchTag(["AbilitiesNotAdded", "PlatformError"], reportFailure),
  ),
).pipe(
  Command.withDescription("Add or update abilities from a Git repository"),
);

const trust = Command.make(
  "trust",
  {
    abilities: Argument.String("ability").pipe(
      Argument.withDescription("The abilities of this project to trust"),
      Argument.variadic({ min: 1 }),
    ),
  },
  Effect.fn(
    function* ({ abilities }) {
      yield* print(yield* trustProjectAbilities(abilities));
    },
    Effect.catchTag(["AbilitiesNotAdded", "PlatformError"], reportFailure),
  ),
).pipe(
  Command.withDescription(
    "Let Suco run abilities of this project, as their files are now",
  ),
);

const share = Command.make(
  "share",
  {},
  Effect.fn(
    function* () {
      yield* print(yield* shareProjectAbilities);
    },
    Effect.catchTag(["AbilitiesNotShared", "PlatformError"], reportFailure),
  ),
).pipe(
  Command.withDescription(
    "Check the abilities of this repository, which runs their code, and write the index that others search",
  ),
);

const mcp = Command.make("mcp", {}, () =>
  Effect.promise(() => import("./mcp.ts")).pipe(
    Effect.flatMap(({ mcpServer }) => mcpServer),
  ),
).pipe(
  Command.withDescription("Serve every ability to an agent over MCP (stdio)"),
  Command.provide(appLayer),
);

export const cli = Command.make("suco").pipe(
  Command.withDescription("Find, run and create abilities"),
  Command.withSubcommands([list, show, run, state, add, trust, share, mcp]),
  Command.run({ version }),
);
