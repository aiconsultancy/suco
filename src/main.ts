#!/usr/bin/env -S bun --no-install --no-env-file --config=/dev/null --tsconfig-override=/dev/null
import { resolve } from "node:path";
import { currentBinary, execBinary } from "./app/binary.ts";

const binary = currentBinary(resolve(import.meta.dir, ".."));
const startFromSource = () =>
  import("./app/boot.ts").then(({ start }) => {
    start();
  });

// `execBinary` is only done if the binary does not start.
void (binary === undefined
  ? startFromSource()
  : execBinary(binary, process.argv.slice(2)).then(startFromSource));
