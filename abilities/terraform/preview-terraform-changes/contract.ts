import { Schema } from "effect";
import { Ability } from "suco";
import { about, input, TerraformFailed } from "../_terraform/index.ts";

const { Array, Boolean, Int, NullOr, optionalKey, Record, String } = Schema;

export const MOST = 50;
/** In characters, for each text. */
export const LONGEST = 3000;

export class PreviewTerraformChanges extends Ability(
  "preview-terraform-changes",
  {
    description:
      "What would Terraform or OpenTofu change, and what did somebody change by hand? Makes a plan of the code in a folder, and gives what it deletes, replaces, changes and makes. It applies nothing and keeps no plan. It locks the state meanwhile, and the code in the folder can run any program with your rights and your access to the cloud, so read code of strangers first. Suco hides the secrets that it finds, but one can still be there. If somebody applies later, that is a new plan, and it can be another one.",
    effect: "writes",
    input: {
      ...input,
      varFiles: optionalKey(
        Array(Schema.NonEmptyString).annotate({
          description: "For `-var-file`, from the folder",
        }),
      ),
    },
    output: {
      ...about,
      counts: Record(String, Int).annotate({
        description:
          "How many there are of each action. Empty if nothing changes. `replace` deletes the old one with all that is in it. `forget` only takes it out of the state. `read` is data that nobody can read before the rest is applied, and what needs it can still change",
      }),
      first: Array(
        Schema.Struct({
          address: String,
          action: String,
          text: String.annotate({
            description:
              "What Terraform shows of it, also why it is replaced. Without what nobody knows before it is applied",
          }),
        }),
      ).annotate({
        description: `At most ${MOST}, and what deletes something comes first. A text has at most ${LONGEST} characters, and says if there are more`,
      }),
      summary: String.annotate({
        description: "What Terraform says at the end, also the outputs",
      }),
      drift: Array(String).annotate({
        description:
          "What somebody changed by hand since the last apply, and which values. `first` has what the code does about it",
      }),
      checks: Array(String).annotate({
        description: "Each check that does not pass, or is not known yet",
      }),
      warnings: Array(String),
      isComplete: NullOr(Boolean).annotate({
        description:
          "False if the plan leaves out a part, as with `-target`. OpenTofu does not say it, and then it is null",
      }),
      notShown: Array(String).annotate({
        description: "Other parts of the plan that are not empty",
      }),
    },
    errors: [TerraformFailed],
  },
) {}
