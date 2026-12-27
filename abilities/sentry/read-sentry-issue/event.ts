import { Option, Schema } from "effect";
import { maybe } from "../_sentry/index.ts";

const { Int, String, Struct, Unknown } = Schema;
const Text = maybe(String);
const listOf = <S extends Schema.Top>(one: S) => one.pipe(Schema.Array, maybe);

const Stack = Struct({
  frames: listOf(
    Struct({
      filename: Text,
      function: Text,
      lineNo: maybe(Int),
      colNo: maybe(Int),
      inApp: maybe(Schema.Boolean),
      /** A native program without symbols has only these. */
      package: Text,
      symbol: Text,
      instructionAddr: Text,
    }),
  ),
  /** The first that the program left out, and the one after the last of them. */
  framesOmitted: maybe(Schema.Tuple([Int, Int])),
});
/** An error, a thread or a breadcrumb. */
const Value = Struct({
  type: Text,
  value: Text,
  crashed: maybe(Schema.Boolean),
  stacktrace: maybe(Stack),
  timestamp: Text,
  category: Text,
  message: Text,
});
export const Event = Struct({
  eventID: String,
  dateCreated: Text,
  tags: listOf(Struct({ key: String, value: Text })),
  /** What Sentry could not do with the event. */
  errors: listOf(Struct({ type: String, message: Text })),
  entries: Schema.Array(Struct({ type: String, data: Unknown })),
  /** What Sentry itself found, such as a slow query or a job that did not run. */
  occurrence: maybe(Unknown),
});
const decode = Schema.decodeUnknownOption(
  Struct({
    ...Stack.fields,
    values: listOf(Value),
    formatted: Text,
    message: Text,
  }),
);

const MOST = 10;
/** Of the other tags and kinds, only the name is there, because they can have data of a person. */
const TAGS =
  /^(?:browser|environment|handled|level|os|release|runtime|transaction)$/u;
const KINDS = /^(?:breadcrumbs|exception|message|stacktrace|threads)$/u;
/** No person writes a line of 1000 characters. */
const MINIFIED = /\.min\.[cm]?js\b|:\d+:\d{4,}\b/u;

/** What an agent needs of an event. */
export const showEvent = (
  event: typeof Event.Type,
  cut: (text: string) => string,
) => {
  const line = (...parts: ReadonlyArray<string | null | false>) =>
    cut(parts.filter(Boolean).join(" "));
  const listOfSome = (texts: ReadonlyArray<string>) => [
    ...texts.slice(0, MOST).map(cut),
    ...(texts.length > MOST ? [`${texts.length - MOST} more`] : []),
  ];
  const stackOf = (error: string, stack: typeof Stack.Type | null) => {
    const frames = (stack?.frames ?? []).toReversed();
    const [start, end] = stack?.framesOmitted ?? [0, 0];
    return {
      error,
      frames: frames
        .toSorted((a, b) => Number(b.inApp) - Number(a.inApp))
        .slice(0, MOST)
        .map((one) => {
          // Behind the name of a file can be a part of an address.
          const [file] = (one.filename ?? "").split(/[?#]/u);
          // The folder of a library can have the name of a person.
          const library = one.package?.split(/[/\\]/u).at(-1);
          const place = [file || library || "unknown", one.lineNo, one.colNo];
          return line(
            place.filter((part) => part !== null).join(":"),
            one.function ?? one.symbol ?? one.instructionAddr,
            one.inApp === false && "(library)",
          );
        }),
      moreFrames: Math.max(0, frames.length - MOST) + end - start,
    };
  };

  const entries = event.entries.map(({ type, data }) => ({
    type,
    part: KINDS.test(type) ? Option.getOrNull(decode(data)) : null,
  }));
  const valuesOf = (kind: string) =>
    entries.flatMap(({ type, part }) =>
      type === kind ? (part?.values ?? []) : [],
    );

  const errors = [
    ...valuesOf("exception")
      .toReversed()
      .map(({ type, value, stacktrace }) =>
        stackOf(line(type && `${type}:`, value), stacktrace),
      ),
    // A message can have one beside it.
    ...entries.flatMap(({ type, part }) =>
      type === "stacktrace" && part ? [stackOf("Stack", part)] : [],
    ),
  ];
  // A program that crashed can have its stack only in a thread.
  const threads = valuesOf("threads");
  const [thread] = errors.some(({ frames }) => frames[0])
    ? []
    : threads
        .filter(({ stacktrace }) => stacktrace?.frames?.[0])
        .toSorted((a, b) => Number(b.crashed) - Number(a.crashed));
  const stacks = thread
    ? [...errors, stackOf("Thread", thread.stacktrace)]
    : errors;
  const isMinified = stacks
    .flatMap(({ frames }) => frames)
    .some((frame) => MINIFIED.test(frame));
  const part = entries.find(({ type }) => type === "message")?.part;
  const text = part?.formatted ?? part?.message;
  const crumbs = valuesOf("breadcrumbs");
  const tags = event.tags ?? [];
  const more = [
    [stacks.length - MOST, "more stacks"],
    [threads.length - (thread ? 1 : 0), "threads"],
    [crumbs.length - MOST, "older breadcrumbs"],
  ] as const;

  return {
    id: event.eventID,
    at: event.dateCreated,
    message: text ? line(text) : null,
    stacks: stacks.slice(0, MOST),
    problems: listOfSome([
      ...new Set(event.errors?.map(({ type, message }) => message ?? type)),
      ...(isMinified ? ["The code is minified, without a source map"] : []),
    ]),
    breadcrumbs: crumbs
      .slice(-MOST)
      .map((one) => line(one.timestamp, one.category, one.message)),
    tags: tags
      .filter(({ key }) => TAGS.test(key))
      .map(({ key, value }) => line(`${key}:`, value)),
    notShown: listOfSome([
      ...more.flatMap(([count, what]) =>
        count > 0 ? [`${count} ${what}`] : [],
      ),
      ...entries.flatMap(({ type, part }) => (part === null ? [type] : [])),
      ...(event.occurrence === null ? [] : ["occurrence"]),
      ...tags.flatMap(({ key }) => (TAGS.test(key) ? [] : [`tag ${key}`])),
    ]),
  };
};
