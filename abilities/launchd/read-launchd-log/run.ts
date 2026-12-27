import { Effect, FileSystem, Stream } from "effect";
import { orRefuse, refuse } from "../_launchd/errors.ts";
import { makeLaunchd } from "../_launchd/service.ts";
import { ReadLaunchdLog } from "./contract.ts";

/** Nothing makes a log shorter, so read only its end. */
const MOST_BYTES = 65_536;

export const ReadLaunchdLogImplementation = ReadLaunchdLog.implement(
  Effect.gen(function* () {
    const { readAll } = yield* makeLaunchd;
    const fs = yield* FileSystem.FileSystem;

    return Effect.fn(function* ({ label, lines = 100 }) {
      const all = (yield* readAll).filter((one) => one.label === label);
      const { StandardErrorPath, StandardOutPath } = all[0]?.definition ?? {};
      const logFile = StandardErrorPath ?? StandardOutPath;
      if (all.length !== 1 || logFile === undefined) {
        return yield* refuse(
          `There is not one clear definition of ${label} that names a file for the log. Look with read-launchd-services`,
        );
      }
      const { type, size } = yield* fs.stat(logFile);
      if (type !== "File") {
        return yield* refuse(`${logFile} is not a normal file`);
      }
      const offset = Math.max(0, Number(size) - MOST_BYTES);
      const text = yield* fs
        .stream(logFile, { offset, bytesToRead: MOST_BYTES })
        .pipe(Stream.decodeText, Stream.mkString);
      const parts = text.split(/(?<=\n)/u);
      return {
        logFile,
        log: parts.slice(-lines).join(""),
        truncated: offset > 0 || parts.length > lines,
      };
    }, orRefuse);
  }),
);
