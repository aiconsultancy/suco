import { Schema } from "effect";
import { Ability } from "suco";
import { project, Project, SUPABASE } from "../_supabase/index.ts";

const { Array, NullOr, optionalKey, String, Struct } = Schema;
export const Service = Struct({
  name: String,
  status: String,
  error: optionalKey(String),
});

export class ReadSupabaseProjects extends Ability("read-supabase-projects", {
  description:
    "Which projects are there in Supabase, and are they active, paused or restoring? With `project`, only that one, and if its database, sign-in, REST, realtime and storage work. `services` is null without `project`, and if it is paused. A status is ACTIVE_HEALTHY if all is well, INACTIVE if the project is paused, and UNKNOWN if Supabase could not say it.",
  effect: "reads",
  input: { project: optionalKey(project) },
  output: { projects: Array(Project), services: NullOr(Array(Service)) },
  ...SUPABASE,
}) {}
