import { Effect, Schema } from "effect";
import { makeAskHosts } from "suco/hosts";
import { containersIn, linesOf, SHELL } from "../_docker/index.ts";
import { MOST, ReadDockerInventory } from "./contract.ts";

const SCRIPT = `${SHELL}
all=$(docker container ls --all --quiet --no-trunc)
inspect $(echo "$all" | head -n ${String(MOST + 1)})
echo disk
docker system df --format '{{json .}}'
`;

const Disk = Schema.Struct({
  Type: Schema.String,
  TotalCount: Schema.FiniteFromString,
  Active: Schema.FiniteFromString,
  Size: Schema.String,
  Reclaimable: Schema.String,
});

const read = Effect.fnUntraced(function* (stdout: string) {
  const [containers = "", disk = ""] = stdout.split(/^disk\n/mu);
  const all = yield* containersIn(containers);
  const usage = yield* linesOf(Disk, disk);
  return {
    containers: all.slice(0, MOST),
    more: all.length > MOST,
    disk: usage.map((one) => ({
      type: one.Type,
      count: one.TotalCount,
      active: one.Active,
      size: one.Size,
      reclaimable: one.Reclaimable,
    })),
  };
});

export const ReadDockerInventoryImplementation = ReadDockerInventory.implement(
  Effect.map(
    makeAskHosts,
    (ask) => (given) =>
      ask({ ...given, script: SCRIPT, timeoutSeconds: 45, read }),
  ),
);
