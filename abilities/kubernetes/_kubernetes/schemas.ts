import { Schema } from "effect";

const PART = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?";
export const Label = Schema.String.check(
  Schema.isPattern(new RegExp(`^${PART}$`, "u")),
  Schema.isMaxLength(63),
);
const Name = Schema.String.check(
  Schema.isPattern(new RegExp(`^${PART}(?:\\.${PART})*$`, "u")),
  Schema.isMaxLength(253),
);

/** What each input has, so that a change is never in another cluster than the caller thinks. */
export const SCOPE = {
  context: Schema.String.check(Schema.isPattern(/^[^\s-]\S*$/u)),
  namespace: Label,
};
export type Scope = Schema.Struct.Type<typeof SCOPE>;

/** One object of these kinds, by its exact name. */
export const targetOf = <const K extends ReadonlyArray<string>>(
  ...kinds: K
) => ({ ...SCOPE, kind: Schema.Literals(kinds), name: Name });
