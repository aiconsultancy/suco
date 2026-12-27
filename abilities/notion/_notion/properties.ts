import {
  Array,
  Effect,
  identity,
  Option,
  Record,
  Schema,
  SchemaGetter,
} from "effect";

const { Boolean, NonEmptyString, NullOr, optionalKey, String, Struct } = Schema;

/** Only for reading. */
const asText = <A>(
  from: Schema.Codec<A, unknown>,
  textOf: (value: A) => string,
) =>
  from.pipe(
    Schema.decodeTo(String, {
      decode: SchemaGetter.transform(textOf),
      encode: SchemaGetter.forbidden(() => "This is only for reading"),
    }),
  );
const Name = asText(Struct({ name: String }), ({ name }) => name);
const Id = asText(Struct({ id: String }), ({ id }) => id);
export const Words = asText(
  Schema.Array(Struct({ plain_text: String })),
  (parts) => parts.map(({ plain_text }) => plain_text).join(""),
);
/** All that Notion gives of some results in a list. With an address, it is another mistake. */
export const OnlyId = asText(
  Struct({ id: String, url: optionalKey(Schema.Never) }),
  ({ id }) => id,
);
const Person = Struct({ id: String, name: optionalKey(NullOr(String)) });

/** What is left of a value that has more than somebody needs. Each other value stays as it is. */
const SHORT: Readonly<Record<string, Schema.Codec<Schema.Json, unknown>>> = {
  title: Words,
  rich_text: Words,
  select: NullOr(Name),
  status: NullOr(Name),
  multi_select: Schema.Array(Name),
  files: Schema.Array(Name),
  relation: Schema.Array(Id),
  people: Schema.Array(Person),
  created_by: Person,
  last_edited_by: Person,
  verification: NullOr(Struct({ state: String })),
  // A formula or a rollup that Notion could not work out.
  unsupported: Schema.Never,
  incomplete: Schema.Never,
};

const Property = Schema.StructWithRest(
  Struct({ type: String, has_more: optionalKey(Boolean) }),
  [Schema.Record(String, Schema.Unknown)],
);
type Property = typeof Property.Type;
/** The values of a page as Notion gives them, by the name of the property. */
export const Properties = Schema.Record(String, Property);
type Properties = typeof Properties.Type;

/** Nothing if there is no such value. What a formula or a rollup gives has a type again. */
const valueOf = (property: unknown): Option.Option<Schema.Json> =>
  Option.flatMap(Schema.decodeUnknownOption(Property)(property), (one) => {
    const { type, [type]: value } = one;
    if (type === "formula" || type === "rollup") {
      return valueOf(value);
    }
    return type === "array"
      ? Option.all(Array.ensure(value).map(valueOf))
      : Schema.decodeUnknownOption(SHORT[type] ?? Schema.Json)(value);
  });
/** Notion gives at most 25 people or pages, and says it only for pages. */
const isCut = ({ type, has_more = false, people }: Property) =>
  has_more || (type === "people" && Array.ensure(people).length >= 25);

export const About = { id: String, url: String, last_edited_time: String };
/** A page as Notion gives it. Only a row has a `data_source_id`. */
export const Page = Struct({
  ...About,
  parent: Struct({ data_source_id: optionalKey(String) }),
  properties: Properties,
});
type Page = typeof Page.Type;
export const Shown = {
  ...About,
  properties: Schema.Record(String, Schema.Json),
  incomplete: Schema.Array(String).annotate({
    description:
      "Properties that can have more than is here, and those that are null because Notion could not give the value",
  }),
};
export const show = <P extends Page>({ parent: _, ...page }: P) => ({
  ...page,
  properties: Record.map(page.properties, (one) =>
    Option.getOrNull(valueOf(one)),
  ),
  incomplete: Object.keys(
    Record.filter(
      page.properties,
      (one) => isCut(one) || Option.isNone(valueOf(one)),
    ),
  ),
});
/** What a page that is no row has. */
export const NO_ROW = { title: { type: "title" } };
export const titlesIn = (properties: Definitions) =>
  Object.keys(properties).filter((one) => properties[one]?.type === "title");
export const titleOf = (properties: Properties) =>
  Object.values(properties)
    .flatMap(({ title }) =>
      Option.toArray(Schema.decodeUnknownOption(Words)(title)),
    )
    .join("");

const Options = optionalKey(
  Struct({
    options: Schema.Array(Name),
    groups: optionalKey(Schema.Array(Name)),
  }),
);
const Definition = Struct({
  type: String,
  select: Options,
  multi_select: Options,
  status: Options,
  relation: optionalKey(Struct({ data_source_id: String })),
});
/** What a database says about each property of its rows. */
export const Definitions = Schema.Record(String, Definition);
type Definitions = typeof Definitions.Type;
export const definitions = Schema.toType(Definitions);

/** The call does not fit the database, and these are its properties. */
export class NotionMismatch extends Schema.TaggedError<NotionMismatch>()(
  "NotionMismatch",
  { reason: String, properties: optionalKey(definitions) },
) {}
export const definitionOf = (properties: Definitions, name: string) =>
  Effect.fromOption(Record.get(properties, name), () =>
    NotionMismatch.make({
      reason: `There is no property "${name}"`,
      properties,
    }),
  );
/** Those that the property does not have. Not each property has options. */
export const wrongOptions = (
  { select, multi_select, status }: typeof Definition.Type,
  value: unknown,
) => {
  const options = (select ?? multi_select ?? status)?.options;
  return Array.ensure(value ?? [])
    .map(globalThis.String)
    .filter((one) => options?.includes(one) === false);
};

/** Notion takes at most 2000 characters in one piece. With `u`, one character here can count as two. */
const piecesOf = (text: string) =>
  (text.match(/[^]{1,1000}/gu) ?? []).map((content) => ({ text: { content } }));
const taken =
  <A>(from: Schema.Codec<A>, make: (value: A) => Schema.Json) =>
  (value: unknown) =>
    Effect.map(Schema.decodeUnknownEffect(from)(value), make);
const listOf = (key: string) => Array.map((one: string) => ({ [key]: one }));
const Texts = Schema.Array(String);
const Choice = NullOr(NonEmptyString);
const Day = NullOr(Schema.JsonObject);
/** A link must not run code. */
const Line = NullOr(
  String.check(Schema.isPattern(/^(?!\s*(?:javascript|vbscript|data):)[^]/iu)),
);
/** How Notion takes the values that somebody can change. */
const TAKEN: Readonly<Record<string, ReturnType<typeof taken>>> = {
  title: taken(String, piecesOf),
  rich_text: taken(String, piecesOf),
  number: taken(NullOr(Schema.Finite), identity),
  checkbox: taken(Boolean, identity),
  email: taken(Line, identity),
  phone_number: taken(Line, identity),
  url: taken(Line, identity),
  select: taken(Choice, (name) => name && { name }),
  status: taken(Choice, (name) => name && { name }),
  multi_select: taken(Texts, listOf("name")),
  relation: taken(Texts, listOf("id")),
  people: taken(Schema.Array(Struct({ id: String })), identity),
  date: taken(Day, (day) => day && { end: null, time_zone: null, ...day }),
};
/** What Notion takes for these values, if they fit the database. */
export const takenBy = (
  properties: Definitions,
  values: Readonly<Record<string, Schema.Json>>,
) =>
  Effect.all(
    Record.map(
      values,
      Effect.fnUntraced(function* (value: Schema.Json, name: string) {
        const definition = yield* definitionOf(properties, name);
        const { type } = definition;
        const mismatch = (reason: string) =>
          NotionMismatch.make({ reason: `"${name}" ${reason}`, properties });
        const take = TAKEN[type] ?? taken(Schema.Never, identity);
        const made = yield* take(value).pipe(
          Effect.mapError(({ message }) =>
            mismatch(`is a ${type}, so Suco cannot write this: ${message}`),
          ),
        );
        const wrong = wrongOptions(definition, value);
        // Of a select, Notion would make them without a word, for all who use the database.
        return wrong.length === 0
          ? { [type]: made }
          : yield* mismatch(
              `has no option ${wrong.join(", ")}. Suco makes no new one, so somebody must add it in Notion first`,
            );
      }),
    ),
  );
