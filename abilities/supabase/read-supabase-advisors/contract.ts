import { Schema } from "effect";
import { Ability } from "suco";
import { project, SUPABASE } from "../_supabase/index.ts";

const { Array, Boolean, Int, String, Struct } = Schema;
export const MOST = 50;

export class ReadSupabaseAdvisors extends Ability("read-supabase-advisors", {
  description: `What is unsafe or slow in the database of a Supabase project? Gives what its advisors found, such as tables without row level security or foreign keys without an index: where, why, and a link that explains it. The worst come first, each with at most ${MOST} places. Some can be on purpose, so ask before you change something. \`notChecked\` says which checks did not run, and why: then nobody knows what they would find, also if \`problems\` is empty. If \`projectStatus\` is INACTIVE, the project is paused, and nothing in it works.`,
  effect: "reads",
  input: { project },
  output: {
    projectStatus: String,
    problems: Array(
      Struct({
        name: String,
        level: String.annotate({ description: "ERROR, WARN or INFO" }),
        categories: Array(String),
        why: String,
        link: String,
        found: Int,
        places: Array(String),
        more: Boolean,
      }),
    ),
    notChecked: Array(String),
  },
  ...SUPABASE,
}) {}
