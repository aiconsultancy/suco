import { Schema } from "effect";
import { Ability } from "suco";

export class SiteBroken extends Schema.TaggedError<SiteBroken>()("SiteBroken", {
  problems: Schema.Array(Schema.String),
}) {}

export class CheckSite extends Ability("check-site", {
  description:
    "Check the website in `site/dist`: each link to the page itself leads somewhere, each file is there, and its policy lets nothing load from another server.",
  effect: "reads",
  input: {},
  output: { links: Schema.Int, bytes: Schema.Int },
  errors: [SiteBroken],
}) {}
