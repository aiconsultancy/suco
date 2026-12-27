import { stripVTControlCharacters } from "node:util";
import { Array as Arrays, Effect, Schema } from "effect";
import { hideSecrets } from "suco/hide";
import { RequestFailed } from "suco/http";
import { makeAzureDevops, maybe } from "../_azure-devops/index.ts";
import { ReadAzureDevopsPipelineFailure, RUNS, STEPS } from "./contract.ts";
import { errorsOf, failuresIn, Part } from "./failures.ts";

const { Array, Int, String, Struct } = Schema;
/** In characters. The end says why a step failed. */
const LONGEST = { log: 4000, error: 1000 };
/** A log can have many MB, so Suco asks only for what is after the last error, and for so many lines before it. */
const LINES = 1000;

const listOf = <S extends Schema.Top>(one: S) => Struct({ value: Array(one) });
const Run = Struct({
  id: Int,
  definition: Struct({ id: Int, name: String }),
  repository: maybe(Struct({ name: maybe(String) })),
  sourceBranch: String,
  sourceVersion: maybe(String),
  queueTime: String,
  status: String,
  result: maybe(String),
  validationResults: maybe(
    Array(Struct({ result: String, message: maybe(String) })),
  ),
});
/** At the start of each line of a log. */
const TIME = /^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/gmu;

export const ReadAzureDevopsPipelineFailureImplementation =
  ReadAzureDevopsPipelineFailure.implement(
    Effect.map(makeAzureDevops, (connect) =>
      Effect.fn(
        function* ({ project, of, logs = false }, { secrets }) {
          const { base, ask, hide, hasMore } = yield* connect(
            secrets.AZURE_DEVOPS_TOKEN,
          );
          const inProject = `/${encodeURIComponent(project)}`;
          const path = `${inProject}/_apis/build/builds`;
          // Azure DevOps itself hides only the values of secret variables.
          const clean = (text: string) =>
            hideSecrets(stripVTControlCharacters(hide(text)));

          const findRuns = Effect.gen(function* () {
            if ("run" in of) {
              return [yield* ask(`${path}/${of.run}`, Run)];
            }
            const { value } = yield* ask(path, listOf(Run), {
              branchName: of.branch.replace(/^(?!refs\/)/u, "refs/heads/"),
              queryOrder: "queueTimeDescending",
              maxBuildsPerDefinition: 1,
              $top: RUNS + 1,
            });
            return value;
          });
          const failuresOf = ({ id: run }: typeof Run.Type) =>
            ask(
              `${path}/${run}/timeline`,
              Struct({ records: maybe(Array(Part)) }),
            ).pipe(
              // Azure DevOps knows the run, but nothing in it has started.
              Effect.catchIf(
                ({ status }) => status === 204 || status === 404,
                () => Effect.succeed({ records: [] }),
              ),
              Effect.map(({ records }) =>
                failuresIn(records ?? []).map((one) => ({ ...one, run })),
              ),
            );
          const readLog = (run: number, part: Part) => {
            if (!part.log) {
              return Effect.succeed({
                problem: "Azure DevOps has no log of it",
              });
            }
            const last = errorsOf(part).at(-1)?.data?.logFileLineNumber;
            const startLine = Math.max(0, Number(last ?? 0) - LINES);
            return ask(`${path}/${run}/logs/${part.log.id}`, listOf(String), {
              startLine,
            }).pipe(
              Effect.match({
                onSuccess: ({ value }) => {
                  const text = clean(value.join("\n").replaceAll(TIME, ""));
                  return {
                    log: text.slice(-LONGEST.log).toWellFormed(),
                    truncated: startLine > 0 || text.length > LONGEST.log,
                  };
                },
                onFailure: ({ reason }) => ({ problem: reason }),
              }),
            );
          };

          const found = yield* findRuns;
          const moreRuns = (yield* hasMore) || found.length > RUNS;
          // The documentation does not say if one for each pipeline works without a list of pipelines.
          const runs = Arrays.dedupeWith(
            found.slice(0, RUNS),
            (one, other) => one.definition.id === other.definition.id,
          );
          const failures = (yield* Effect.forEach(
            runs.filter(({ result }) => result !== "succeeded"),
            failuresOf,
            { concurrency: 3 },
          )).flat();
          const failedSteps = yield* Effect.forEach(
            failures.slice(0, STEPS),
            Effect.fnUntraced(function* ({ part, name, run }) {
              const errors = errorsOf(part);
              return {
                run,
                name,
                result: part.result ?? "",
                errors: errors.map(({ message }) =>
                  clean(message ?? "")
                    .slice(0, LONGEST.error)
                    .toWellFormed(),
                ),
                moreErrors: (part.errorCount ?? 0) > errors.length,
                ...(logs ? yield* readLog(run, part) : {}),
              };
            }),
            { concurrency: 3 },
          );
          return {
            runs: runs.map((run) => ({
              id: run.id,
              pipeline: run.definition.name,
              repository: run.repository?.name ?? null,
              branch: run.sourceBranch,
              commit: run.sourceVersion ?? null,
              queued: run.queueTime,
              status: run.status,
              result: run.result ?? null,
              problems: (run.validationResults ?? []).flatMap((one) =>
                one.result === "error" ? [clean(one.message ?? "")] : [],
              ),
              url: `${base}${inProject}/_build/results?buildId=${run.id}`,
            })),
            moreRuns,
            failedSteps,
            more: failures.length > STEPS,
          };
        },
        Effect.timeoutOrElse({
          duration: "120 seconds",
          orElse: () =>
            RequestFailed.make({
              host: "Azure DevOps",
              reason: "No answer in 120 seconds",
            }),
        }),
      ),
    ),
  );
