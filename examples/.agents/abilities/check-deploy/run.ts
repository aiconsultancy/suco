import { Effect } from "effect";
import { PingHost } from "suco/hosts";
import { CheckEnv } from "../check-env/contract.ts";
import { ListChanges } from "../list-changes/contract.ts";
import { CheckDeploy } from "./contract.ts";

export const CheckDeployImplementation = CheckDeploy.implement(
  Effect.gen(function* () {
    const checkEnv = yield* CheckEnv;
    const listChanges = yield* ListChanges;
    const pingHost = yield* PingHost;

    return Effect.fn(function* ({ server }) {
      const [{ missing }, { tag, commits }, { reachable }] = yield* Effect.all(
        [checkEnv({}), listChanges({}), pingHost({ host: server })],
        { concurrency: "unbounded" },
      );
      const problems = missing.map((name) => `${name} is not in .env`);
      if (commits.length === 0) {
        problems.push(`There is nothing new since ${tag}`);
      }
      if (!reachable) {
        problems.push(`${server} does not answer`);
      }
      return { ready: problems.length === 0, problems, changes: commits };
    });
  }),
);
