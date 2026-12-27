import { Schema } from "effect";
import { Ability } from "suco";

export class SiteBroken extends Schema.TaggedError<SiteBroken>()("SiteBroken", {
  problems: Schema.Array(Schema.String),
}) {}

export class CheckSite extends Ability("check-site", {
  description:
    "Check a website of static files: each link to one of its pages leads somewhere, each file that a page needs is there and is not too large, and the policy of each page lets nothing load from another server.",
  effect: "reads",
  input: {
    folder: Schema.NonEmptyString.annotate({
      description: "It has an `index.html`, such as dist/docs",
    }),
  },
  output: {
    pages: Schema.Int,
    links: Schema.Int,
    bytes: Schema.Int.annotate({
      description: "What a visitor of the largest page downloads, compressed",
    }),
  },
  errors: [SiteBroken],
}) {}
