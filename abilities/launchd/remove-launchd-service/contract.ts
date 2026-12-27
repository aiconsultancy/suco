import { Schema } from "effect";
import { Ability } from "suco";
import { LaunchdFailed, LaunchdUncertain } from "../_launchd/errors.ts";
import { OwnLabel } from "../_launchd/schemas.ts";

export class RemoveLaunchdService extends Ability("remove-launchd-service", {
  description:
    "Stop a launchd service of the user on this Mac that Suco made, and delete its definition. Its program and its log stay. If there is no such service, `changed` is false.",
  effect: "destroys",
  input: { label: OwnLabel },
  output: { changed: Schema.Boolean },
  errors: [LaunchdFailed, LaunchdUncertain],
}) {}
