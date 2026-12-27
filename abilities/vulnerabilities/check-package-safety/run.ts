import { Array, Effect } from "effect";
import { knownOf } from "../_vulnerabilities/osv.ts";
import { makeScanner } from "../_vulnerabilities/scanner.ts";
import { makeReadVersions } from "../_vulnerabilities/versions.ts";
import { CheckPackageSafety } from "./contract.ts";

export const CheckPackageSafetyImplementation = CheckPackageSafety.implement(
  Effect.gen(function* () {
    const { ask, findFixes } = yield* makeScanner;
    const readVersions = yield* makeReadVersions;
    return Effect.fn(function* ({ ecosystem, name, version }) {
      const newest = yield* readVersions({ ecosystem, name }).pipe(
        Effect.map((versions) => {
          const one = versions.find((each) => each.isDefault) ?? versions[0];
          return {
            version: one.versionKey.version,
            publishedAt: one.publishedAt ?? null,
            deprecated: one.isDeprecated ? one.deprecatedReason : null,
          };
        }),
        // Somebody can still want to know if an old version was malware.
        Effect.catchIf(
          ({ status }) => status === 404 && version !== undefined,
          () => Effect.succeed(null),
        ),
      );
      const wanted = version ?? newest?.version ?? "";
      const one = Array.of({ ecosystem, name, version: wanted });
      const [known] = yield* ask(one);
      const [fix = null] = yield* findFixes([known]);
      return { version: wanted, newest, ...knownOf(known), fix };
    });
  }),
);
