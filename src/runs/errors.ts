import { Schema } from "effect";

/** The history does not show the latest runs yet. A later read can succeed. */
export class RunHistoryUnavailable extends Schema.TaggedError<RunHistoryUnavailable>()(
  "RunHistoryUnavailable",
  { ability: Schema.String },
) {}
