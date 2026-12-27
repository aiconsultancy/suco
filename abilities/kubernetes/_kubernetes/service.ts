import { Effect, type Schema } from "effect";
import { makeExecute } from "suco/commands";
import { KubernetesFailed, KubernetesUncertain } from "./errors.ts";
import type { Scope } from "./schemas.ts";

/** The cluster or `kubectl` says no, so nothing has changed. */
const REFUSED =
  /^Error from server \((?:BadRequest|Conflict|Forbidden|Invalid|NotFound|Unauthorized)\):|^error: (?:Expected resource version|context "[^"]*" does not exist|[^\n]*can't restart paused deployment)/mu;
const LONGEST = 2000;

export const failed = (reason: string) =>
  KubernetesFailed.make({ reason: reason.slice(0, LONGEST) });

/** Without the group, `kubectl` could take another kind with the same name. */
export const resource = (kind: string, name: string) =>
  kind === "pod" ? `pod/${name}` : `${kind}s.apps/${name}`;

const makeKubectl = <E>(uncertain: (reason: string) => E) =>
  Effect.map(
    makeExecute,
    (execute) =>
      ({ context, namespace }: Scope) =>
      (args: ReadonlyArray<string>, seconds = 15) =>
        execute(
          "kubectl",
          [`--context=${context}`, `--namespace=${namespace}`, ...args],
          { env: { KUBECTL_KUBERC: "false" } },
        ).pipe(
          // After a crash, it can have happened.
          Effect.mapError(({ reason }) =>
            reason.startsWith("NotFound")
              ? failed("Could not run kubectl. Check PATH.")
              : uncertain(reason),
          ),
          Effect.timeoutOrElse({
            duration: `${seconds} seconds`,
            orElse: () =>
              Effect.fail(uncertain(`No answer in ${String(seconds)} seconds`)),
          }),
          Effect.flatMap(({ exitCode, stdout, stderr }) =>
            exitCode === 0
              ? Effect.succeed(stdout)
              : Effect.fail(
                  (REFUSED.test(stderr) ? failed : uncertain)(
                    stderr.trim() ||
                      `kubectl exited with code ${String(exitCode)}`,
                  ),
                ),
          ),
        ),
  );

/** Make a function that asks one namespace something with `kubectl`, and gives what it prints. */
export const makeRead = makeKubectl(failed);

/** The same for a change. */
export const makeWrite = makeKubectl((reason) =>
  KubernetesUncertain.make({
    reason: `${reason.slice(0, LONGEST)}. It can have happened, so look at the workload before you try again`,
  }),
);

/** What `kubectl` printed has another form. */
export const unreadable = ({ message }: Schema.SchemaError) =>
  failed(`Suco cannot read the answer: ${message}`);
