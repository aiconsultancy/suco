import { Effect } from "effect";
import { makeReadFrom } from "../../client/index.ts";
import { ReadValsSecret } from "./contract.ts";

const VALS = { command: "vals", page: "https://github.com/helmfile/vals" };

export const ReadValsSecretImplementation = ReadValsSecret.implement(
  Effect.map(
    makeReadFrom,
    (readFrom) =>
      ({ address }) =>
        readFrom(VALS)("get", address),
  ),
);
