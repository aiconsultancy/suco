import { Schema } from "effect";

/** No certificate was made, and those that are there did not change. */
export class LetsencryptFailed extends Schema.TaggedError<LetsencryptFailed>()(
  "LetsencryptFailed",
  { reason: Schema.String },
) {}

export const failed = (reason: string) => LetsencryptFailed.make({ reason });

export const Certificate = Schema.Struct({
  file: Schema.String,
  names: Schema.Array(Schema.String),
  issuer: Schema.String.annotate({
    description: "A test certificate has (STAGING) in it",
  }),
  ends: Schema.String,
  daysLeft: Schema.Int.annotate({ description: "Below 0 if it has ended" }),
});
