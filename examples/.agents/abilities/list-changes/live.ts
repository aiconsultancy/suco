import { Effect } from "effect";
import { makeRun } from "suco/commands";
import { ListChanges } from "./contract.ts";

export const ListChangesLive = ListChanges.live(
  Effect.map(makeRun, (run) =>
    Effect.fn(function* () {
      const last = yield* run("git", "describe", "--tags", "--abbrev=0");
      const tag = last.trim();
      const log = yield* run("git", "log", "--format=%s", `${tag}..HEAD`);
      return { tag, commits: log.split("\n").filter((line) => line !== "") };
    }),
  ),
);
