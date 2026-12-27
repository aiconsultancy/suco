# Write an ability

An ability is a folder with its name and two files. `contract.ts` says what the ability does, and
`run.ts` does it. If an ability only joins other abilities, write a [workflow](workflows.md) instead.

You can also ask your agent: "Make a Suco ability that …". The Suco skill tells it how.

## Choose the place

| Folder                           | Who can use it                                                       |
| -------------------------------- | -------------------------------------------------------------------- |
| `~/.agents/abilities`            | You, in all your projects. Suco runs these without a question        |
| `.agents/abilities` of a project | All who work on the project. Each person [trusts](trust.md) it first |

**Suco runs the code in `~/.agents/abilities` at each start, with your permissions.** Put only abilities
there that you trust.

## Write the contract

```ts
// ~/.agents/abilities/say-hello/contract.ts
import { Schema } from "effect";
import { Ability } from "suco";

export class SayHello extends Ability("say-hello", {
  description: "Say hello to somebody.",
  effect: "reads",
  input: { name: Schema.String },
  output: { text: Schema.String },
}) {}
```

| Field                  | What it is                                                                              |
| ---------------------- | --------------------------------------------------------------------------------------- |
| `description`          | What the ability does. An agent chooses the ability by this text                        |
| `effect`               | `reads`, `writes` or `destroys`. See [the three effects](concepts.md#the-three-effects) |
| `input`, `output`      | The fields, each with an Effect Schema                                                  |
| `errors`               | The errors that the caller can get                                                      |
| `uses`                 | The abilities that this ability calls                                                   |
| `secrets`              | The [keys](secrets.md#declare-a-secret-in-your-ability) that it needs                   |
| `state`, `keepResults` | What it [remembers](state.md) between calls                                             |

Only `description`, `effect`, `input` and `output` are required.

**Describe each field that its name does not explain**, with `.annotate({ description: "…" })`. An agent sees this text, and no
comment. Write it before a check of your own (`Schema.makeFilter`), because it gets lost after one. `suco show say-hello`
shows what an agent sees.

## Write the behaviour

```ts
// ~/.agents/abilities/say-hello/run.ts
import { Effect } from "effect";
import { SayHello } from "./contract.ts";

export const SayHelloImplementation = SayHello.implement(
  Effect.succeed(({ name }) => Effect.succeed({ text: `Hello ${name}` })),
);
```

`implement` takes an Effect that returns the function that does the work. Get what the function needs in that
Effect, such as another ability or a function that runs programs.

Now run it:

```sh
suco run say-hello --input '{"name":"you"}'
```

If an ability does not work, Suco leaves it out with a warning. The other abilities still work.

Before Suco 0.7.0, `run.ts` had the name `live.ts`, and `implement` the name `live`. The old names still
work, with a warning.

## Call another ability

This ability runs `ping-host` for two hosts at the same time:

```ts
// ~/.agents/abilities/compare-hosts/contract.ts
import { Schema } from "effect";
import { Ability } from "suco";
import { PingHost, PingUnavailable } from "suco/hosts";

export class CompareHosts extends Ability("compare-hosts", {
  description: "Do these two hosts give the same answer to a ping?",
  effect: "reads",
  input: { one: Schema.String, other: Schema.String },
  output: { same: Schema.Boolean },
  errors: [PingUnavailable],
  uses: [PingHost],
}) {}
```

```ts
// ~/.agents/abilities/compare-hosts/run.ts
import { Effect } from "effect";
import { PingHost } from "suco/hosts";
import { CompareHosts } from "./contract.ts";

export const CompareHostsImplementation = CompareHosts.implement(
  Effect.gen(function* () {
    const pingHost = yield* PingHost;

    return Effect.fn(function* ({ one, other }) {
      const [first, second] = yield* Effect.all(
        [pingHost({ host: one }), pingHost({ host: other })],
        { concurrency: 2 },
      );
      return { same: first.reachable === second.reachable };
    });
  }),
);
```

- **An ability of Suco:** copy the `import` that `suco show ping-host` prints. It has the ability and its
  errors.
- **An ability of yours:** import it from `../<name>/contract.ts`.
- **An ability that you added:** import it with its [namespace](add.md#namespaces), as in
  `../laranja/say-hello/contract.ts`.

## Ask a web service

`suco/http` sends a request and reads the answer:

```ts
import { Effect, Redacted, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import { makeRead } from "suco/http";
import { ReadServers } from "./contract.ts";

const Reply = Schema.fromJsonString(
  Schema.Struct({
    servers: Schema.Array(Schema.Struct({ name: Schema.String })),
  }),
);

export const ReadServersImplementation = ReadServers.implement(
  Effect.map(makeRead, (read) =>
    Effect.fn(function* (_, { secrets }) {
      const token = yield* secrets.SERVICE_TOKEN;
      const { servers } = yield* read(
        HttpClientRequest.get("https://api.example.com/servers").pipe(
          HttpClientRequest.bearerToken(Redacted.value(token)),
        ),
        Reply,
      );
      return { servers };
    }),
  ),
);
```

- **`makeRead` is for a request that changes nothing**, also if it is a POST. If the service is too busy, it tries
  again, at most two times. It fails with `RequestFailed`.
- **`makeWrite` is for a request that can change something.** It never tries again. `RequestFailed` means that the
  service did not do it. `RequestUncertain` means that nobody knows, for example because the answer did not come. Look
  at the service before you try again.
- Put these errors in the `errors` of the contract. Both have the `host`, a `reason`, and the HTTP `status` if there was an
  answer, such as 401 for a wrong token.
- Both follow no redirect, so a token goes only to the server that you named. They give up after 30 seconds, and keep the
  address of the request out of errors and [traces](traces.md), because it can have a token.

**The address of the server must not be an input.** An agent can get an input from a text of a stranger, and your token
would then go to a server of that stranger. Read the address from a setting, as `Config.String("SERVICE_URL")`.

## What an ability can import

- `effect`, `effect/encoding`, `effect/http` and `effect/process`
- `suco`, and the areas of Suco, such as `suco/hosts` and `suco/files`
- `suco/commands`, which runs programs. `makeRun` returns what the program prints. `makeExecute` can also
  give it a stdin and a folder, and returns its exit code
- `suco/http`, which [asks a web service](#ask-a-web-service)
- the modules of Node and Bun, such as `node:fs`
- files in the same folder, other abilities, and [shared helpers](share.md#share-code-between-abilities)

An ability cannot use npm packages, and Suco does not download them.

**An ability must not write to stdout**, for example with `console.log`. Suco sends its results there.

An ability of yours cannot replace an ability of Suco that has the same name.
