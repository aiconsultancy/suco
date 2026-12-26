import { Schema } from "effect";

export const LinearIssue = Schema.Struct({
  /** The key of the team and a number, as in ENG-12. */
  identifier: Schema.String,
  title: Schema.String,
  url: Schema.String,
  /** Teams name their own states. `type` has the same values in each team. */
  state: Schema.Struct({ name: Schema.String, type: Schema.String }),
});

/** The GraphQL fields of a `LinearIssue`. */
export const LINEAR_ISSUE_FIELDS = "identifier title url state { name type }";

/** What an ability needs to use Linear. */
export const LINEAR_SECRETS = {
  LINEAR_API_KEY:
    "a personal API key of Linear, from Settings > Security & access",
};

export const NEW_ISSUE = {
  team: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  description: Schema.optionalKey(Schema.String),
};
