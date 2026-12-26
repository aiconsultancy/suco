import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";

/** Nothing has changed on GitHub. */
export class SiteNotPublished extends Schema.TaggedError<SiteNotPublished>()(
  "SiteNotPublished",
  { reason: Schema.String },
) {}

/** The files are on the branch `gh-pages`, but GitHub did not say that visitors see them. */
export class SiteNotLive extends Schema.TaggedError<SiteNotLive>()(
  "SiteNotLive",
  {
    /** Not there if GitHub did not make a site. */
    url: Schema.optionalKey(Schema.String),
    commit: Schema.String,
    reason: Schema.String,
  },
) {}

export class PublishGithubPages extends Ability("publish-github-pages", {
  description:
    "Publish a folder of static files, such as a website or built documentation, on GitHub Pages, and wait until it is live. It replaces what is there. Everybody can then read it, also if the repository is private. It needs `git` and `gh`, and runs in a clone of the repository, whose files and branches it does not change.",
  effect: "destroys",
  input: {
    folder: Schema.NonEmptyString.annotate({
      description: "It has an `index.html`, such as `dist`",
    }),
  },
  output: {
    url: Schema.String,
    commit: Schema.String.annotate({
      description: "On the branch `gh-pages`. Each version of the site is one",
    }),
    changed: Schema.Boolean.annotate({
      description: "False if the same files were there already",
    }),
  },
  errors: [SiteNotPublished, SiteNotLive, CommandFailed],
}) {}
