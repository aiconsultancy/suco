import { Schema } from "effect";
import { Ability } from "suco";
import { GithubFailed, GithubUncertain, Repository } from "../_github/index.ts";

const { Boolean, NonEmptyString, optionalKey, String, Struct } = Schema;

export const Item = Struct({
  title: String.check(Schema.isPattern(/^.*\S.*$/u)).annotate({
    description:
      "What is different, such as: The orders have an export. Also the text for somebody who cannot see the picture",
  }),
  markdown: optionalKey(
    NonEmptyString.annotate({
      description: "Such as the `markdown` of `compare-command-output`",
    }),
  ),
  file: optionalKey(
    NonEmptyString.annotate({
      description:
        "A PNG, JPEG, GIF, WebP or SVG of at most 10 MB, such as the `file` of `make-review-card`. Needs gh 2.99 or newer",
    }),
  ),
}).check(
  Schema.makeFilter(
    ({ markdown, file }) =>
      (markdown ?? file) !== undefined ||
      "It needs `markdown`, a `file` or both",
  ),
);

export class AddPullRequestEvidence extends Ability(
  "add-pull-request-evidence",
  {
    description:
      "Show in the text of a GitHub pull request what is different, before and after. Puts pictures and Markdown into one section `Evidence`, in place of what was there, and leaves the rest of the text as it is. Look at each picture and text first: in a public repository everybody can see them, and an uploaded picture stays. Use only made-up data.",
    // It replaces what was in the section, and nobody can take back what was public.
    effect: "destroys",
    input: {
      repository: Repository,
      number: Schema.Int.check(Schema.isGreaterThan(0)),
      commit: String.check(Schema.isPattern(/^[0-9a-fA-F]{7,40}$/u)).annotate({
        description:
          "What the evidence shows. It must be the newest commit of the pull request",
      }),
      items: Schema.Array(Item).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(50),
      ),
    },
    output: {
      url: String,
      isPublic: Boolean,
      changed: Boolean.annotate({
        description: "False if exactly this evidence was there already",
      }),
    },
    errors: [GithubFailed, GithubUncertain],
  },
) {}
