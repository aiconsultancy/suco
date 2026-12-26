// oxlint-disable effecttsgo/unstable-api-usage -- it is the OpenTelemetry of Effect, and the Effect version is pinned
import {
  Config,
  DateTime,
  Effect,
  Option,
  Predicate,
  Schema,
  Tracer,
} from "effect";
import { Digest } from "effect/crypto";
import { Headers, HttpTraceContext } from "effect/http";
import { projectOf } from "suco/local";
import { CurrentCaller } from "suco/runs";

export const CallId = Schema.NonEmptyString.check(Schema.isMaxLength(200));

/** Who calls. An agent gives this beside the input of an ability, and the ability never sees it. */
export const Call = Schema.Struct({
  session: Schema.optionalKey(CallId),
  /** The same name in separate calls joins them in one trace. */
  trace: Schema.optionalKey(CallId),
});
export type Call = typeof Call.Type;

/** The field for it beside the input of an ability. */
const FIELD = "_suco";
const { schema: callSchema } = Schema.toJsonSchemaDocument(Call, {
  onExcessProperty: "error",
});

/** The JSON Schema of an input, with the field for the call. */
export const withCallField = (schema: unknown) => {
  const input = Predicate.isObject(schema) ? schema : {};
  const own = input["properties"];
  return {
    ...input,
    properties: {
      ...(Predicate.isObject(own) ? own : {}),
      [FIELD]: callSchema,
    },
  };
};

const decodeCall = Schema.decodeUnknownEffect(Call, {
  onExcessProperty: "error",
});

/** Take the call out of what an agent gives, so that the ability never sees it. */
export const takeCall = Effect.fnUntraced(function* (given: unknown) {
  if (!Predicate.isObject(given) || !Object.hasOwn(given, FIELD)) {
    return { call: {}, input: given };
  }
  const { [FIELD]: call, ...input } = given;
  return { call: yield* decodeCall(call), input };
});

/** What OpenCode and Codex send with each call of a tool. */
const SESSION_KEYS = ["ai.opencode/sessionID", "threadId"];
const isId = Schema.is(CallId);

export const callInMetadata = (
  metadata: Readonly<Record<string, unknown>> = {},
): Call => {
  const session = SESSION_KEYS.map((key) => metadata[key]).find(isId);
  return session === undefined ? {} : { session };
};

/**
 * The first of these variables with a value that Suco can use. A wrong value counts as not set,
 * because these variables are optional.
 */
const firstOf = (names: ReadonlyArray<string>) =>
  Effect.firstSuccessOf(names.map((name) => Config.schema(CallId, name))).pipe(
    Effect.option,
  );
const sessionOfShell = firstOf([
  "SUCO_SESSION",
  "OPENCODE_SESSION_ID",
  "CODEX_THREAD_ID",
  "CLAUDE_CODE_SESSION_ID",
]).pipe(Effect.map(Option.getOrUndefined));
const traceOfShell = Effect.all({
  trace: firstOf(["SUCO_TRACE"]).pipe(Effect.map(Option.getOrUndefined)),
  parent: firstOf(["TRACEPARENT"]).pipe(
    Effect.map(
      Option.flatMap((traceparent) =>
        HttpTraceContext.fromHeaders(Headers.fromInput({ traceparent })),
      ),
    ),
  ),
});
const NO_TRACE = { trace: undefined, parent: Option.none() };

const encodeText = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);

/**
 * Make the function that does work for a call. The spans of the work have the session, and are in
 * the trace of the call.
 */
export const makeCalledBy = Effect.gen(function* () {
  const { digestHex } = yield* Digest.Digest;
  const project = yield* projectOf(".").pipe(
    Effect.map(({ id }) => id),
    Effect.orElseSucceed(() => ""),
  );

  /**
   * The parent span of all calls with this session and this name. Each process calculates the same
   * span, so nobody has to start it. Without a session, a name counts for one day in one project.
   * Whoever gives a name wants to see the trace, so a sampler that asks the parent keeps it.
   */
  const spanOf = Effect.fnUntraced(function* (
    session: string | undefined,
    trace: string,
  ) {
    const day = DateTime.formatIsoDateUtc(yield* DateTime.now);
    const text = yield* encodeText(
      session === undefined ? [project, day, trace] : [session, trace],
    ).pipe(Effect.orDie);
    const hash = yield* digestHex(
      Digest.sha256,
      new TextEncoder().encode(text),
    );
    return Tracer.externalSpan({
      traceId: hash.slice(0, 32),
      spanId: hash.slice(32, 48),
    });
  });

  // The MCP server has a span for each call, and lives longer than the shell that started it.
  const traceAround = Effect.currentParentSpan.pipe(
    Effect.matchEffect({
      onFailure: () => traceOfShell,
      onSuccess: () => Effect.succeed(NO_TRACE),
    }),
  );

  return (call: Call) =>
    <A, E, R>(work: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        const session = call.session ?? (yield* sessionOfShell);
        const around = yield* traceAround;
        const trace = call.trace ?? around.trace;
        const parent =
          trace === undefined
            ? around.parent
            : Option.some(yield* spanOf(session, trace));
        const marked = work.pipe(
          Effect.annotateSpans({
            ...(session !== undefined && { "session.id": session }),
            ...(trace !== undefined && { "suco.trace": trace }),
          }),
          Effect.provideService(CurrentCaller, {
            session: session ?? null,
            trace: trace ?? null,
          }),
        );
        return yield* Option.match(parent, {
          onNone: () => marked,
          onSome: (span) => Effect.withParentSpan(marked, span),
        });
      });
});
