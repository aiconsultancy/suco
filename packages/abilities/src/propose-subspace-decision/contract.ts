import { Schema } from "effect";
import { Ability } from "suco";
import {
  SUBSPACE_ERRORS,
  SUBSPACE_SECRETS,
  SubspaceAgent,
  SubspaceDecision,
  SubspaceDecisionOption,
  SubspaceReference,
  SubspaceText,
  SubspaceTitle,
} from "../../clients/subspace/index.ts";

export class ProposeSubspaceDecision extends Ability(
  "propose-subspace-decision",
  {
    description:
      "Ask the user to decide something that others must know about later, such as a change to the architecture, the data or the scope. This only records a proposal in Subspace: the user answers there. Tell the user the identifier, and do not start work that depends on it until `read-subspace-decision` says that it is accepted. First look with `find-subspace-decisions` if there is one. `title` is the question. `decision` is Markdown that starts with your recommendation. `choices` are the answers that the user can select, and `issues` are the issues that it is about, such as NAV-12, with the main one first. `agent` is your exact model and version. After `SubspaceUnavailable` the proposal can exist, so look before you try again.",
    effect: "writes",
    input: {
      project: SubspaceReference,
      title: SubspaceTitle,
      decision: SubspaceText,
      context: Schema.optionalKey(SubspaceText),
      why: Schema.optionalKey(SubspaceText),
      alternatives: Schema.optionalKey(SubspaceText),
      implications: Schema.optionalKey(SubspaceText),
      choices: Schema.optionalKey(
        Schema.Struct({
          options: Schema.Array(SubspaceDecisionOption).check(
            Schema.isMinLength(2),
            Schema.isMaxLength(10),
          ),
          /** The `id` of the option that you recommend. */
          recommended: Schema.String,
        }).check(
          Schema.makeFilter(
            ({ options, recommended }) =>
              options.some(({ id }) => id === recommended) ||
              "Expected `recommended` to be the `id` of an option",
          ),
        ),
      ),
      issues: Schema.optionalKey(
        Schema.Array(SubspaceReference).check(Schema.isMaxLength(100)),
      ),
      agent: Schema.optionalKey(SubspaceAgent),
    },
    output: SubspaceDecision.fields,
    errors: SUBSPACE_ERRORS,
    secrets: SUBSPACE_SECRETS,
  },
) {}
