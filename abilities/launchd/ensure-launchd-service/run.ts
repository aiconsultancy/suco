import { Effect, Equal, FileSystem, Predicate, Record, Schema } from "effect";
import { orRefuse, orUnknown, refuse } from "../_launchd/errors.ts";
import { makeLaunchd } from "../_launchd/service.ts";
import { EnsureLaunchdService } from "./contract.ts";

const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export const EnsureLaunchdServiceImplementation =
  EnsureLaunchdService.implement(
    Effect.gen(function* () {
      const { find, run } = yield* makeLaunchd;
      const fs = yield* FileSystem.FileSystem;

      return Effect.fn(function* (input) {
        const { label, command, at, everySeconds, atLogin, keepRunning } =
          input;
        if (![at, everySeconds, atLogin, keepRunning].some(Boolean)) {
          return yield* refuse("Say when it starts, such as with at");
        }
        const service = yield* find(label);
        const { directory, domain, file, isLoaded, load, logFile, old } =
          service;
        const [program] = command;
        const { type, mode } = yield* fs.stat(program);
        if (!program.startsWith("/") || type !== "File" || !(mode & 0o111)) {
          return yield* refuse(`${program} is not the full path of a program`);
        }
        // This text can change too, but then the error of `bootstrap` still says that it is off.
        const off = yield* run("launchctl", "print-disabled", domain);
        if (/^=> (?:true|disabled)/u.test(off.split(`"${label}" `)[1] ?? "")) {
          return yield* refuse(
            `Somebody turned ${label} off. To turn it on: launchctl enable ${domain}/${label}`,
          );
        }
        const all = {
          Label: label,
          ProgramArguments: command,
          StartCalendarInterval: at,
          StartInterval: everySeconds,
          RunAtLoad: atLogin,
          KeepAlive: keepRunning,
          StandardOutPath: logFile,
          StandardErrorPath: logFile,
        };
        const definition = Record.filter(all, Predicate.isNotUndefined);
        const isSame = Equal.equals(old?.definition, definition);

        // If launchd refuses the new definition, put the old one back.
        const replace = Effect.gen(function* () {
          yield* fs.makeDirectory(directory, { recursive: true });
          const beside = yield* fs.makeTempDirectoryScoped({ directory });
          const [draft, backup] = [`${beside}/draft`, `${beside}/backup`];
          yield* fs.writeFileString(draft, yield* encode(definition));
          yield* run("plutil", "-convert", "xml1", draft);
          yield* fs.chmod(draft, 0o600);
          // This is the same file with one more name, so its rights stay.
          yield* old ? fs.link(file, backup) : Effect.void;
          const putBack = old ? fs.rename(backup, file) : fs.remove(file);

          yield* service.unload;
          yield* fs.rename(draft, file).pipe(
            Effect.andThen(load),
            orRefuse,
            Effect.catchTag("LaunchdFailed", ({ reason }) =>
              putBack.pipe(
                Effect.andThen(isLoaded ? load : service.check(false)),
                orUnknown(`${reason}. Suco could not put the old one back`),
                Effect.andThen(refuse(`${reason}. All is as it was before`)),
              ),
            ),
          );
        }).pipe(Effect.scoped, Effect.uninterruptible);

        const changed = !isSame || !isLoaded;
        if (changed) {
          yield* isSame ? load : replace;
        }
        return { changed, file, logFile };
      }, orRefuse);
    }),
  );
