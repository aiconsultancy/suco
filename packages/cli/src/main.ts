#!/usr/bin/env -S bun --no-install --no-env-file --config=/dev/null --tsconfig-override=/dev/null
import { resolve } from "node:path";
import { currentBinary, execBinary } from "./binary.ts";

const binary = currentBinary(resolve(import.meta.dir, "../../.."));
if (binary !== undefined) {
  execBinary(binary, process.argv.slice(2));
}
void import("./boot.ts").then(({ start }) => start());
