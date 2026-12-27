import { Effect } from "effect";
import { makeLaunchd } from "../_launchd/service.ts";
import { ReadLaunchdServices } from "./contract.ts";

export const ReadLaunchdServicesImplementation = ReadLaunchdServices.implement(
  Effect.map(makeLaunchd, ({ list, readAll }) =>
    Effect.fn(function* () {
      const found = yield* readAll;
      const states = yield* list;
      const services = found.map(({ definition, ...one }) => ({
        ...one,
        command:
          definition?.ProgramArguments ??
          (definition?.Program === undefined ? null : [definition.Program]),
        loaded: states.has(one.label),
        ...states.get(one.label),
      }));
      return { services };
    }),
  ),
);
