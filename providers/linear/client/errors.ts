import { Schema } from "effect";
import { SecretMissing } from "suco";

/** Linear refused the API key. */
export class LinearAccessDenied extends Schema.TaggedError<LinearAccessDenied>()(
  "LinearAccessDenied",
  { reason: Schema.String },
) {}

/** Linear gave no answer, or an answer that reports another problem. */
export class LinearRequestFailed extends Schema.TaggedError<LinearRequestFailed>()(
  "LinearRequestFailed",
  { reason: Schema.String },
) {}

export class LinearTeamNotFound extends Schema.TaggedError<LinearTeamNotFound>()(
  "LinearTeamNotFound",
  { team: Schema.String },
) {}

export const LINEAR_ERRORS = [
  SecretMissing,
  LinearAccessDenied,
  LinearRequestFailed,
  LinearTeamNotFound,
] as const;
