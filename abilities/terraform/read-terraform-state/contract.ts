import { Schema } from "effect";
import { Ability } from "suco";
import { about, input, TerraformFailed } from "../_terraform/index.ts";

const { Array, Boolean, Int, optionalKey, String } = Schema;

export const MOST = 200;
/** In characters. */
export const LONGEST = 20_000;

export class ReadTerraformState extends Ability("read-terraform-state", {
  description:
    "Which resources does the state of Terraform or OpenTofu have, and which values has one of them? This is what the last apply left. To see if it still is so, use `preview-terraform-changes`. It locks nothing, but starts the providers in `.terraform`. Suco hides what is marked as sensitive, and the passwords, tokens and keys that it finds, but a secret can still be there.",
  effect: "reads",
  input: {
    ...input,
    address: optionalKey(
      String.check(Schema.isPattern(/^[^-]/u)).annotate({
        description:
          "The exact address of one, for its values, such as aws_instance.web[0]",
      }),
    ),
  },
  output: {
    ...about,
    found: Int,
    resources: Array(String).annotate({
      description: `The first ${MOST} addresses. What starts with \`data.\` is only read, and not managed`,
    }),
    text: String.annotate({
      description:
        "With `address` what Terraform shows of it, and without it the outputs",
    }),
    truncated: Boolean.annotate({
      description: `True if the text had more than ${LONGEST} characters`,
    }),
  },
  errors: [TerraformFailed],
}) {}
