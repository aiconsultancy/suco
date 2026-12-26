import { Effect } from "effect";
import { makeReadFrom } from "../../client/index.ts";
import { Read1PasswordSecret } from "./contract.ts";

const OP = {
  command: "op",
  page: "https://developer.1password.com/docs/cli/get-started",
};

export const Read1PasswordSecretImplementation = Read1PasswordSecret.implement(
  Effect.map(
    makeReadFrom,
    (readFrom) =>
      ({ address }) =>
        readFrom(OP)("read", "--no-newline", address),
  ),
);
