import { Array, Effect, Schema, Struct } from "effect";
import { hideSecrets } from "../_supabase/clean.ts";
import { makeSupabase, Project } from "../_supabase/index.ts";
import { MOST, ReadSupabaseAdvisors } from "./contract.ts";

const { String } = Schema;
const Lint = Schema.Struct({
  name: String,
  level: String,
  categories: Schema.Array(String),
  description: String,
  detail: String,
  remediation: String,
});
const Lints = Schema.Struct({ lints: Schema.Array(Lint) });
/** Supabase gives these in the place of findings. */
const NOT_RUN = ["advisor_check_unavailable", "project_not_active"];
const isRun = ({ name }: typeof Lint.Type) => !NOT_RUN.includes(name);
const rankOf = ({ level }: typeof Lint.Type) =>
  ["ERROR", "WARN", "INFO"].indexOf(level);

export const ReadSupabaseAdvisorsImplementation =
  ReadSupabaseAdvisors.implement(
    Effect.map(makeSupabase, (connect) =>
      Effect.fn(function* ({ project }, { secrets }) {
        const get = connect(yield* secrets.SUPABASE_ACCESS_TOKEN);
        const path = `/v1/projects/${project}`;
        const { status: projectStatus } = yield* get(path, Project);
        const [answers, failed] = yield* Effect.partition(
          ["security", "performance"],
          (kind) =>
            get(`${path}/advisors/${kind}`, Lints).pipe(
              Effect.mapError((why) => ({ kind, why })),
            ),
          { concurrency: 2 },
        );
        const [first] = failed;
        if (first !== undefined && answers.length === 0) {
          return yield* first.why;
        }
        const all = answers
          .flatMap(({ lints }) => lints)
          .map((one) => ({ ...one, detail: hideSecrets(one.detail) }))
          .toSorted((one, other) => rankOf(one) - rankOf(other));
        const groups = Array.groupBy(all.filter(isRun), ({ name }) => name);
        return {
          projectStatus,
          problems: Object.values(groups).map((group) => ({
            ...Struct.pick(group[0], ["name", "level", "categories"]),
            why: group[0].description,
            link: group[0].remediation,
            found: group.length,
            places: group.slice(0, MOST).map(({ detail }) => detail),
            more: group.length > MOST,
          })),
          notChecked: [
            ...failed.map(({ kind, why }) => `${kind}: ${why.reason}`),
            ...all
              .filter((one) => !isRun(one))
              .map(({ name, detail }) => `${name}: ${detail}`),
          ],
        };
      }),
    ),
  );
