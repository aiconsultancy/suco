import { Effect, Schema, Struct } from "effect";
import { hide } from "../_supabase/clean.ts";
import { makeSupabase, Project } from "../_supabase/index.ts";
import { ReadSupabaseProjects, Service } from "./contract.ts";

const services = "db,auth,rest,realtime,storage";

export const ReadSupabaseProjectsImplementation =
  ReadSupabaseProjects.implement(
    Effect.map(makeSupabase, (connect) =>
      Effect.fn(function* ({ project }, { secrets }) {
        const get = connect(yield* secrets.SUPABASE_ACCESS_TOKEN);
        if (project === undefined) {
          const all = yield* get("/v1/projects", Schema.Array(Project));
          return { projects: all, services: null };
        }
        const path = `/v1/projects/${project}`;
        const one = yield* get(path, Project);
        if (one.status === "INACTIVE") {
          return { projects: [one], services: null };
        }
        const health = Schema.Array(Service);
        const all = yield* get(`${path}/health`, health, { services }).pipe(
          // What is known of the project is still an answer.
          Effect.catch(({ reason: error }) =>
            Effect.succeed([{ name: services, status: "UNKNOWN", error }]),
          ),
        );
        const shown = all.map((one) => Struct.evolve(one, { error: hide }));
        return { projects: [one], services: shown };
      }),
    ),
  );
