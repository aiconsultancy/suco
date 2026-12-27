import { Cause, Effect, Layer, Schema, Sink, Stdio } from "effect";
import { McpProtocol, McpSchema, McpServer } from "effect/ai";
import { type AbilityContract, labelOf, toolNameOf } from "suco";
import { Catalogue } from "suco/catalogue";
import { version } from "suco/package.json";
import {
  callInMetadata,
  makeCalledBy,
  takeCall,
  withCallField,
} from "./call.ts";
import { CodeFailed, makeCode } from "./code.ts";
import {
  contractOf,
  introductionOf,
  isOfSuco,
  shortSchemaOf,
} from "./describe.ts";
import { withoutHalves } from "./json.ts";
import { TO_ADD } from "./to-add.ts";

const INSTRUCTIONS = `Suco runs abilities: capabilities with checked inputs, outputs and errors.
Before you write a script or a shell command, look for a tool here that does the job. To call several, or one in a loop, use code.
If a task will come up again, or others should reuse it, make an ability of it in this project, as the skill suco shows. Without that skill, call create-ability. find-shared-abilities finds those of other people.
More first-party abilities are not here: ${TO_ADD.join(", ")}. If the user works with one of these, offer to run \`suco add <name>\`.
An ability of a project runs only after \`suco trust <name>\`. Ask the user before you do that, unless you wrote all of it in this session, also if it uses what the user trusts already. No answer is not a yes, and neither is a request to use it.
inspect-runs shows what recent runs of an ability did, step by step. To join separate calls in one trace, give each the same name in \`_suco.trace\`.
If an ability fails with SecretMissing, tell the user what to set and where. Do not ask for the value.`;

const READY =
  "\n\nThese abilities are ready in this project. If one fits, call it first. Its whole input is here, so do not search for it. If its effect is `destroys`, ask the user before you call it:";

const FIRST =
  "Before you do a task by hand, call its Suco ability, ready in this project: ";
/** Codex shows an agent only the first line, and cuts it at about 230 characters. */
const MAX_FIRST = 220;

/** Claude Code cuts longer instructions. */
const MAX_INSTRUCTIONS = 4096;
/** Room for the names of the abilities whose introduction does not fit. */
const ROOM_FOR_NAMES = 400;

/**
 * An agent reads the instructions in each session, and searches for a tool only if it has a
 * reason. So they name each ability of the user and the project, with its input if it fits.
 */
export const instructionsFor = (contracts: ReadonlyArray<AbilityContract>) => {
  // The abilities of the project come after those of the user in `contracts`, and matter more.
  const own = contracts.filter((one) => !isOfSuco(one)).toReversed();
  if (own.length === 0) {
    return INSTRUCTIONS;
  }
  /**
   * `lead`, and as many whole names from `start` on as fit in `size`. The names have quotes,
   * because without them a small model wrote run_gate for run-gate.
   */
  const withNames = (lead: string, start: number, size: number) => {
    let text = "";
    for (const { name } of own.slice(start)) {
      const next = `${text === "" ? lead : `${text}, `}"${toolNameOf(name)}"`;
      if (next.length > size) {
        break;
      }
      text = next;
    }
    return text;
  };
  let text = `${withNames(FIRST, 0, MAX_FIRST)}\n${INSTRUCTIONS}${READY}`;
  for (const [i, contract] of own.entries()) {
    const next = `${text}\n${introductionOf(contract)}`;
    const room = i === own.length - 1 ? 0 : ROOM_FOR_NAMES;
    if (next.length + room > MAX_INSTRUCTIONS) {
      const lead = "\n- More, to search for by name: ";
      return text + withNames(lead, i, MAX_INSTRUCTIONS - text.length);
    }
    text = next;
  }
  return text;
};

const decodeTool = Schema.decodeUnknownEffect(McpSchema.Tool);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));

const CodeInput = Schema.Struct({ program: Schema.String });
const STRICT = { onExcessProperty: "error" } as const;
const decodeCode = Schema.decodeUnknownEffect(CodeInput, STRICT);
const encodeCodeFailed = Schema.encodeEffect(CodeFailed);
const codeTool = decodeTool({
  name: "code",
  description: `Combine the abilities of Suco in a short JavaScript program, with loops, filters and parallel calls. Return the JSON that you need, and not each answer.
Call one with its exact name: await tools["ping-host"]({ host }). search("words") gives the contracts that match, and search("") lists all.
Wait with await sleep(5), in seconds.
If an ability fails, catch (e) gives e._tag and its fields. There are no files, network, packages or timers. Call an ability that destroys as its own tool.
Example: const hosts = ["a.example", "b.example"]; const answers = await Promise.all(hosts.map((host) => tools["ping-host"]({ host }))); return hosts.filter((_, i) => !answers[i].reachable);`,
  inputSchema: shortSchemaOf(
    withCallField(Schema.toJsonSchemaDocument(CodeInput, STRICT).schema),
  ),
  annotations: { readOnlyHint: false, destructiveHint: false },
}).pipe(Effect.orDie);

const toolOf = (ability: AbilityContract) => {
  const { name, input, output } = contractOf(ability);
  return decodeTool({
    name: toolNameOf(name),
    // An agent sees this text, but its harness can hide the hints from it.
    description: labelOf(ability),
    inputSchema: shortSchemaOf(withCallField(input)),
    outputSchema: shortSchemaOf(output),
    annotations: {
      readOnlyHint: ability.effect === "reads",
      destructiveHint: ability.effect === "destroys",
    },
  }).pipe(Effect.orDie);
};

const resultOf = (json: Schema.Json, isError: boolean) =>
  encodeJson(json).pipe(
    Effect.orDie,
    Effect.map((text) =>
      McpSchema.CallToolResult.make({
        isError,
        // It is a JSON inside of the message, so the look at the message does not find its halves.
        content: [{ type: "text", text: withoutHalves(text) }],
        ...(isError ? {} : { structuredContent: json }),
      }),
    ),
  );

/** Every ability, as a tool for an agent. */
export const mcpTools = Layer.unwrap(
  Effect.gen(function* () {
    const catalogue = yield* Catalogue;
    const runCode = yield* makeCode;
    const calledBy = yield* makeCalledBy;
    const tools = yield* Effect.forEach(catalogue.abilities, ({ contract }) =>
      toolOf(contract),
    );

    const byTool = new Map(
      catalogue.abilities.map((ability) => [
        toolNameOf(ability.contract.name),
        ability,
      ]),
    );

    const callCode = (payload: unknown) =>
      decodeCode(payload).pipe(
        Effect.mapError(({ message }) =>
          McpSchema.InvalidParams.make({ message }),
        ),
        Effect.flatMap(({ program }) =>
          runCode(program).pipe(
            Effect.flatMap((output) => resultOf(output, false)),
            Effect.catchTag("CodeFailed", (error) =>
              encodeCodeFailed(error).pipe(
                Effect.orDie,
                Effect.flatMap((json) => resultOf(json, true)),
              ),
            ),
          ),
        ),
      );

    const callAbility = (name: string, input: unknown) =>
      Effect.fromNullishOr(byTool.get(name)).pipe(
        Effect.mapError(() => new Cause.NoSuchElementError(name)),
        Effect.flatMap((ability) => ability.invoke(input)),
        Effect.flatMap((output) => resultOf(output, false)),
        Effect.catchTags({
          AbilityFailed: ({ error }) => resultOf(error, true),
          InvalidAbilityInput: ({ issue }) =>
            McpSchema.InvalidParams.make({ message: issue }),
        }),
      );

    // The start is over, and this process lives long. See `plugins/build.ts`.
    Bun.unsafe.setJITPolicy(1);
    return McpServer.toolSource({
      owns: (name) => name === "code" || byTool.has(name),
      list: Effect.succeed([...tools, yield* codeTool]),
      call: Effect.fnUntraced(function* (name, payload) {
        const { requestMetadata } = yield* McpSchema.McpRequestContext;
        const { call, input } = yield* takeCall(payload).pipe(
          Effect.mapError(({ message }) =>
            McpSchema.InvalidParams.make({ message }),
          ),
        );
        const work =
          name === "code" ? callCode(input) : callAbility(name, input);
        return yield* work.pipe(
          calledBy({ ...callInMetadata(requestMetadata), ...call }),
        );
      }),
    });
  }),
);

export const mcpServer = Catalogue.pipe(
  Effect.flatMap(({ abilities }) =>
    McpServer.runStdio({
      name: "suco",
      version,
      instructions: instructionsFor(abilities.map(({ contract }) => contract)),
      protocols: [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18],
      registrations: mcpTools,
    }),
  ),
  Effect.provide(McpServer.McpServer.layer),
  // Each message goes out here, as one text.
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the MCP server of Effect writes to it, and the Effect version is pinned
  Effect.updateService(Stdio.Stdio, (stdio) => ({
    ...stdio,
    stdout: (options) =>
      Sink.mapInput(stdio.stdout(options), (message) =>
        typeof message === "string" ? withoutHalves(message) : message,
      ),
  })),
);
