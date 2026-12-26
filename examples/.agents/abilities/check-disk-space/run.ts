import { statfs } from "node:fs/promises";
import { Effect } from "effect";
import { CheckDiskSpace } from "./contract.ts";

export const CheckDiskSpaceImplementation = CheckDiskSpace.implement(
  Effect.succeed(() =>
    Effect.promise(() => statfs(".")).pipe(
      Effect.map(({ bavail, blocks, bsize }) => ({
        freePercent: Math.floor((100 * bavail) / blocks),
        freeGigabytes: Math.floor((bavail * bsize) / 1e9),
      })),
    ),
  ),
);
