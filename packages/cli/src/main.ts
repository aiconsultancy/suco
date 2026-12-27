#!/usr/bin/env -S bun --no-install --no-env-file --config=/dev/null --tsconfig-override=/dev/null
import { resolve } from "node:path";
import { currentBinary, execBinary } from "./binary.ts";

const binary = currentBinary(resolve(import.meta.dir, "../../.."));
// The first-party abilities are beside these sources, and the binary would get them from GitHub.
if (binary !== undefined && process.argv[2] !== "add") {
  execBinary(binary, process.argv.slice(2));
}
void import("./boot.ts").then(({ start }) => start());
