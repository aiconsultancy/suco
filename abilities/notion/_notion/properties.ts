import { Array, Option, Record, Schema, SchemaGetter } from "effect";

const { Boolean, NullOr, optionalKey, String, Struct } = Schema;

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
export const Shown = {
  ...About,
  properties: Schema.Record(String, Schema.Json),
  incomplete: Schema.Array(String).annotate({
    description:
      "Properties that can have more than is here, and those that are null because Notion could not give the value",
  }),
};
export const show = (properties: Properties) => ({
  properties: Record.map(properties, (one) => Option.getOrNull(valueOf(one))),
  incomplete: Object.keys(
    Record.filter(
      properties,
      (one) => isCut(one) || Option.isNone(valueOf(one)),
    ),
  ),
});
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
/** What a database says about each property of its rows. */
export const Definitions = Schema.Record(
  String,
  Struct({
    type: String,
    select: Options,
    multi_select: Options,
    status: Options,
    relation: optionalKey(Struct({ data_source_id: String })),
  }),
);
