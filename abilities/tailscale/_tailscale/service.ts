import { Effect, Schema } from "effect";
import { makeRun } from "suco/commands";
import { TailscaleUnavailable } from "./errors.ts";
import { Status } from "./schemas.ts";

const TIMEOUT = "30 seconds";

export const unavailable = (reason: string) =>
  TailscaleUnavailable.make({
    reason: `${reason}. Check that Tailscale is installed (https://tailscale.com/download), up to date, running and signed in (\`tailscale up\`)`,
  });

/** Make a function that runs `tailscale` and reads its answer. */
export const makeAskTailscale = Effect.map(
  makeRun,
  (run) =>
    <A>(args: ReadonlyArray<string>, reply: Schema.Codec<A, string>) =>
      run("tailscale", ...args).pipe(
        Effect.timeout(TIMEOUT),
        Effect.flatMap(Schema.decodeEffect(reply)),
        Effect.catchTags({
          CommandFailed: ({ command, reason }) =>
            unavailable(`\`${command}\` failed: ${reason}`),
          TimeoutError: () => unavailable(`No answer in ${TIMEOUT}`),
          SchemaError: ({ message }) =>
            unavailable(`Suco cannot read the answer: ${message}`),
        }),
      ),
);

/** The status of this computer and its peers. It fails if Tailscale does not run. */
export const makeReadStatus = Effect.map(makeAskTailscale, (ask) =>
  ask(["status", "--json"], Status).pipe(
    Effect.filterOrFail(
      ({ BackendState }) => BackendState === "Running",
      ({ BackendState }) => unavailable(`Its state is ${BackendState}`),
    ),
  ),
);
