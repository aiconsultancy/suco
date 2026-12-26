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

export const CallId = Schema.NonEmptyString.check(Schema.isMaxLength(200));

/** Who calls. Each ability can get this, and its author does not declare it. */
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

/** It is a help and not a duty, so a wrong variable is as none. */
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
const traceOfShell = firstOf(["SUCO_TRACE"]).pipe(
  Effect.map(Option.getOrUndefined),
);
const parentOfShell = firstOf(["TRACEPARENT"]).pipe(
  Effect.map(
    Option.flatMap((traceparent) =>
      HttpTraceContext.fromHeaders(Headers.fromInput({ traceparent })),
    ),
  ),
);

/** Make what does work for a call: the spans have the session, and are in the trace. */
export const makeCalledBy = Effect.gen(function* () {
  const { digestHex } = yield* Digest.Digest;
  const project = yield* projectOf(".").pipe(
    Effect.map(({ id }) => id),
    Effect.orElseSucceed(() => ""),
  );

  /**
   * All processes that know the session and the name make the same span of them, and nobody has
   * to start it. Without a session, the name is good for a day in one project.
   */
  const spanOf = Effect.fnUntraced(function* (
    session: string | undefined,
    trace: string,
  ) {
    const day = DateTime.formatIsoDateUtc(yield* DateTime.now);
    const owner = session ?? `${project}\n${day}`;
    const text = `${owner}\n${trace}`;
    const hash = yield* digestHex(
      Digest.sha256,
      new TextEncoder().encode(text),
    );
    return Tracer.externalSpan({
      traceId: hash.slice(0, 32),
      spanId: hash.slice(32, 48),
    });
  });

  /** A name comes first, then the span that this is in, and then the one of the shell. */
  const parentOf = (session: string | undefined, trace: string | undefined) =>
    trace === undefined
      ? Effect.currentParentSpan.pipe(
          Effect.matchEffect({
            onFailure: () => parentOfShell,
            onSuccess: () => Effect.succeedNone,
          }),
        )
      : spanOf(session, trace).pipe(Effect.asSome);

  return (call: Call) =>
    <A, E, R>(work: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        const session = call.session ?? (yield* sessionOfShell);
        const trace = call.trace ?? (yield* traceOfShell);
        const marked = Effect.annotateSpans(work, {
          ...(session !== undefined && { "session.id": session }),
          ...(trace !== undefined && { "suco.trace": trace }),
        });
        return yield* Option.match(yield* parentOf(session, trace), {
          onNone: () => marked,
          onSome: (span) => Effect.withParentSpan(marked, span),
        });
      });
});
