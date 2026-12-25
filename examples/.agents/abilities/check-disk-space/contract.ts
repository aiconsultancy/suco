import { Schema } from "effect";
import { Ability } from "suco";

export class CheckDiskSpace extends Ability("check-disk-space", {
  description:
    "Say how much of the disk that has this project is free. It works on Linux, macOS and Windows.",
  effect: "reads",
  input: {},
  output: { freePercent: Schema.Int, freeGigabytes: Schema.Int },
}) {}
