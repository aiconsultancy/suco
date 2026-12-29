import { Console, Effect, Option, Path, Record, Runtime, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { InvalidAbilityInput } from "suco";
import { Catalogue } from "suco/catalogue";
import { projectOf } from "suco/local";
import { version } from "suco/package.json";
import { add, shareProjectAbilities } from "./abilities.ts";
import { type Call, CallId, makeCalledBy, takeCall } from "./call.ts";
import { makeCode } from "./code.ts";
import { contractOf, summaryOf } from "./describe.ts";
import { withoutHalves } from "./json.ts";
import { appLayer, appFor } from "./layer.ts";
import { StateConfig } from "./state-config.ts";
import { TO_ADD } from "./to-add.ts";

const Printable = Schema.fromJsonString(Schema.Unknown, { space: 2 });

const encode = (value: unknown) =>
  Schema.encodeEffect(Printable)(value).pipe(
    Effect.orDie,
    Effect.map(withoutHalves),
  );
const print = (value: unknown) => Effect.flatMap(encode(value), Console.log);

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
  encode(failure).pipe(
    Effect.flatMap(Console.error),
    Effect.andThen(Effect.fail(CommandFailed.make())),
  );

/** Print what `work` gives, or its failure, as JSON. */
const respond = <A, E extends { readonly _tag: string }, R>(
  work: Effect.Effect<A, E, R>,
) => work.pipe(Effect.flatMap(print), Effect.catch(reportFailure));

const get = (name: string) => Catalogue.use((catalogue) => catalogue.get(name));

const ability = Argument.String("ability").pipe(
  Argument.withDescription("The ability's name"),
);

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Json));

/** The text of an argument, or that on stdin for `-`. */
const textOf = (argument: string) =>
  argument === "-"
    ? Effect.promise(() => Bun.stdin.text())
    : Effect.succeed(argument);

/** Who calls, for each command that runs abilities. */
const caller = {
  session: Flag.String("session").pipe(
    Flag.withSchema(CallId),
    Flag.withDescription("The session of the agent, for the traces"),
    Flag.optional,
  ),
  trace: Flag.String("trace").pipe(
    Flag.withSchema(CallId),
    Flag.withDescription("Join all calls with this name in one trace"),
    Flag.optional,
  ),
};
const callOf = (flags: Record<keyof Call, Option.Option<string>>) =>
  Record.getSomes(flags);

const list = Command.make(
  "list",
  { query: Argument.String("query").pipe(Argument.variadic()) },
  ({ query }) =>
    Catalogue.use((catalogue) =>
      print(
        catalogue
          .search(query.join(" "))
          .map(({ contract }) => summaryOf(contract)),
      ),
    ),
).pipe(
  Command.withDescription("List abilities that match every word"),
  Command.provide(appLayer),
);

const show = Command.make("show", { ability }, ({ ability }) =>
  get(ability).pipe(
    Effect.map(({ contract }) => contractOf(contract)),
    respond,
  ),
).pipe(
  Command.withDescription(
    "Show an ability's Schemas and the abilities it uses",
  ),
  Command.provide(appLayer),
);

const location = {
  state: Flag.String("state").pipe(
    Flag.withDescription(
      "Remote state address: Postgres (postgres), S3 (s3://), Cloudflare D1 (d1://) or Azure Blob Storage (azure://)",
    ),
    Flag.optional,
  ),
  projectName: Flag.String("project-name").pipe(
    Flag.withDescription("Project name for remote state"),
    Flag.optional,
  ),
};
const run = Command.make(
  "run",
  {
    ability,
    input: Flag.String("input").pipe(
      Flag.withDescription(
        "The ability's input, as JSON. Use - to read it from stdin, where no other user can see it",
      ),
      Flag.withDefault("{}"),
    ),
    ...location,
    ...caller,
  },
  Effect.fn(function* ({ ability, input: given, ...flags }) {
    const { invoke } = yield* get(ability);
    const calledBy = yield* makeCalledBy;
    const { call, input } = yield* textOf(given).pipe(
      Effect.flatMap(decodeJson),
      Effect.flatMap(takeCall),
      Effect.mapError(({ message }) =>
        InvalidAbilityInput.make({ ability, issue: message }),
      ),
    );
    return yield* invoke(input).pipe(calledBy({ ...call, ...callOf(flags) }));
  }, respond),
).pipe(
  Command.withDescription("Run an ability and print its output as JSON"),
  Command.provide((args) => appFor(args)),
);

const code = Command.make(
  "code",
  { program: Argument.String("program"), ...location, ...caller },
  Effect.fn(function* ({ program, ...flags }) {
    const runCode = yield* makeCode;
    const calledBy = yield* makeCalledBy;
    return yield* textOf(program).pipe(
      Effect.flatMap(runCode),
      calledBy(callOf(flags)),
    );
  }, respond),
).pipe(
  Command.withDescription(
    "Combine abilities in JavaScript. Use - to read from stdin",
  ),
  Command.provide((args) => appFor(args)),
);

const state = Command.make(
  "state",
  {
    ability,
    ...location,
    clear: Flag.Boolean("clear").pipe(
      Flag.withDescription("Forget what the ability remembers"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(function* (args) {
    const found = yield* get(args.ability);
    const state = Option.getOrUndefined(found.state);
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
    return {
      ...(yield* StateConfig.pipe(
        Effect.map(({ address, name, data, source, projectSource }) => ({
          source,
          destination: address ?? Option.getOrElse(data, () => "local"),
          ...(address && { project: name ?? "git origin", projectSource }),
        })),
      )),
      ...(state && {
        scope: state.scope,
        state: Option.getOrNull(yield* state.stored),
      }),
      ...((hasResults || results.length > 0) && { results }),
    };
  }, respond),
).pipe(
  Command.withDescription("Show or clear what an ability remembers here"),
  Command.provide((args) => appFor(args)),
);

const addCommand = Command.make(
  "add",
  {
    source: Argument.String("source").pipe(
      Argument.withDescription(
        `First-party abilities by their name: ${TO_ADD.join(", ")}; or owner/repo on GitHub, a Git URL or a path; end with #<branch, tag or commit> to choose one`,
      ),
    ),
    abilities: Argument.String("ability").pipe(
      Argument.withDescription("The abilities to add. Without any: all"),
      Argument.variadic(),
    ),
    isForProject: Flag.Boolean("project").pipe(
      Flag.withDescription(
        "Add them to this project, for all who work on it, and not only for you",
      ),
      Flag.withDefault(false),
    ),
  },
  ({ abilities, ...options }) => respond(add({ ...options, names: abilities })),
).pipe(
  Command.withDescription(
    "Add or update abilities, of Suco or from a Git repository",
  ),
);

const trust = Command.make(
  "trust",
  {
    abilities: Argument.String("ability").pipe(
      Argument.withDescription("The abilities of this project to trust"),
      Argument.variadic(),
    ),
  },
  ({ abilities }) =>
    Effect.promise(() => import("./trust.ts")).pipe(
      Effect.flatMap((module) => respond(module.trust(abilities))),
    ),
).pipe(
  Command.withDescription(
    "Trust named abilities, or approve project state settings without a name",
  ),
);

const share = Command.make("share", {}, () =>
  respond(shareProjectAbilities),
).pipe(
  Command.withDescription(
    "Check the abilities of this repository, which runs their code, and write the index that others search",
  ),
);

const remindCommand = Command.make(
  "remind",
  {
    write: Flag.Boolean("write").pipe(
      Flag.withDescription(
        "Change the file. Without this, only show the change",
      ),
      Flag.withDefault(false),
    ),
    remove: Flag.Boolean("remove").pipe(
      Flag.withDescription("Take the reminder out again"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(function* (options) {
    const paths = yield* Path.Path;
    const { root } = yield* projectOf(paths.resolve("."));
    const { remind } = yield* Effect.promise(() => import("./reminder.ts"));
    return yield* remind({ root, ...options });
  }, respond),
).pipe(
  Command.withDescription(
    "Remind agents of Suco in the AGENTS.md of this project",
  ),
);

const mcp = Command.make("mcp", location, () =>
  Effect.promise(() => import("./mcp.ts")).pipe(
    Effect.flatMap(({ mcpServer }) => mcpServer),
  ),
).pipe(
  Command.withDescription("Serve every ability to an agent over MCP (stdio)"),
  Command.provide((args) => appFor(args)),
);

const control = Effect.promise(() => import("./daemon.ts"));
const config = Flag.String("config").pipe(Flag.optional);

const daemon = Command.make("daemon").pipe(
  Command.withDescription("Manage the background daemon and active runs"),
  Command.withSubcommands([
    ...(["install", "run"] as const).map((action) =>
      Command.make(action, { config }, (args) =>
        respond(
          control.pipe(
            Effect.flatMap((m) =>
              m.manage(action, Option.getOrUndefined(args.config)),
            ),
          ),
        ),
      ),
    ),
    ...(["start", "stop", "status", "remove", "runs", "restart"] as const).map(
      (action) =>
        Command.make(action, {}, () =>
          respond(control.pipe(Effect.flatMap((m) => m.manage(action)))),
        ).pipe(
          Command.withDescription(
            action === "restart"
              ? "Reload configuration without interrupting active runs"
              : `${action} the daemon`,
          ),
        ),
    ),
    Command.make("cancel", { id: Argument.String("run-id") }, ({ id }) =>
      respond(control.pipe(Effect.flatMap((m) => m.cancel(id)))),
    ),
  ]),
);

const service = Command.make("service").pipe(
  Command.withDescription("List or install event services"),
  Command.withSubcommands([
    Command.make("list", {}, () =>
      respond(control.pipe(Effect.flatMap((m) => m.listServices))),
    ),
    Command.make(
      "add",
      { source: Argument.String("source"), name: Argument.String("name") },
      ({ source, name }) =>
        respond(
          control.pipe(Effect.flatMap((m) => m.addService(source, name))),
        ),
    ),
  ]),
);

export const cli = Command.make("suco").pipe(
  Command.withDescription("Find, run and create abilities"),
  Command.withSubcommands([
    list,
    show,
    run,
    code,
    state,
    addCommand,
    trust,
    share,
    remindCommand,
    daemon,
    service,
    mcp,
  ]),
  Command.run({ version }),
);
