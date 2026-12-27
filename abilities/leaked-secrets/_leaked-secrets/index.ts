import { Effect, Schema } from "effect";
import { hideSecrets } from "suco/hide";

const { Array, Int, isBetween, optionalKey, String } = Schema;

/** The scan did not run to its end, so nobody knows if there is a secret. */
export class ScanFailed extends Schema.TaggedError<ScanFailed>()("ScanFailed", {
  folder: String,
  reason: String,
}) {}
export const failed = (folder: string, reason: string) =>
  ScanFailed.make({
    folder: hideSecrets(folder),
    reason: hideSecrets(reason.trim()).slice(0, 2000),
  });

export const timeoutSeconds = optionalKey(
  Int.check(isBetween({ minimum: 1, maximum: 600 })).annotate({
    description: "For all of it. Default: 120",
  }),
);
export const notSeen = Array(String).annotate({
  description:
    "What gitleaks did not look at, and what the rules of the repository hide. If it is not empty, no secret found does not say much",
});
/** How many an answer has. `found` says how many there are. */
export const MOST = 100;

/** The time limit around all that an ability does. */
export const within = <A, E, R>(
  work: Effect.Effect<A, E, R>,
  input: { readonly folder?: string; readonly timeoutSeconds?: number },
) => {
  const { folder = ".", timeoutSeconds: seconds = 120 } = input;
  return work.pipe(
    Effect.timeoutOrElse({
      duration: `${seconds} seconds`,
      orElse: () => failed(folder, `Not ready after ${seconds} seconds`),
    }),
  );
};
