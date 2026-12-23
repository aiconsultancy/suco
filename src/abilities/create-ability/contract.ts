import { Schema } from "effect";
import { Ability, AbilityName } from "../../ability/index.ts";
import {
  FileExists,
  FileNotWritten,
  WriteFile,
} from "../write-file/contract.ts";

export class CreateAbility extends Ability("create-ability", {
  description:
    "Scaffold a new ability in a suco repository: its contract, implementation and test. Search for an ability to reuse or compose first.",
  effect: "writes",
  input: {
    repository: Schema.NonEmptyString,
    name: AbilityName,
    description: Schema.NonEmptyString,
  },
  output: {
    files: Schema.Array(Schema.String),
    nextSteps: Schema.Array(Schema.String),
  },
  errors: [FileExists, FileNotWritten],
  uses: [WriteFile],
}) {}
