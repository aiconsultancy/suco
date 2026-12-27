import { Effect, Schema } from "effect";

/** Suco could not do it here, or did not want to. All is as it was. */
export class LaunchdFailed extends Schema.TaggedError<LaunchdFailed>()(
  "LaunchdFailed",
  { reason: Schema.String },
) {
  override get message() {
    return this.reason;
  }
}

/** A change has started, and nobody knows if launchd did all of it. */
export class LaunchdUncertain extends Schema.TaggedError<LaunchdUncertain>()(
  "LaunchdUncertain",
  { reason: Schema.String },
) {
  override get message() {
    return this.reason;
  }
}

type Problem = { readonly message: string };
export const refuse = (reason: string) => LaunchdFailed.make({ reason });
/** Each error but a `LaunchdUncertain` becomes a `LaunchdFailed`. */
export const orRefuse = <A, E extends Problem, R>(
  self: Effect.Effect<A, E, R>,
) =>
  Effect.mapError(self, (error) =>
    Schema.is(LaunchdUncertain)(error) ? error : refuse(error.message),
  );
export const orUnknown = (what: string) =>
  Effect.mapError(({ message }: Problem) =>
    LaunchdUncertain.make({ reason: `${what}. ${message}` }),
  );
