import { Schema } from "effect";
import { Ability } from "suco";
import { KNOWN, ScanFailed } from "../_vulnerabilities/osv.ts";

const { Array, Boolean, Int, NullOr, optionalKey, String, Struct } = Schema;

const Vulnerable = Struct({
  name: String,
  version: String,
  lockFile: String,
  groups: Array(String).annotate({ description: "Such as dev" }),
  broughtBy: NullOr(Array(String)).annotate({
    description:
      "What to change in package.json: the package itself, or those that need it. null if nobody knows, as for each other lock file than package-lock.json",
  }),
  ...KNOWN,
});

export class FindVulnerablePackages extends Ability(
  "find-vulnerable-packages",
  {
    description:
      "Which packages must change in this project, because OSV knows vulnerabilities in them or malware? Reads the lock files in a folder and below it with osv-scanner. For each package, it gives one version to take against all of them, and the direct dependencies that bring it. None found does not prove that all is well: OSV does not know private packages, and `problems` says what nobody looked at. The names and versions of all packages go to osv.dev, and those of the vulnerable ones to deps.dev too.",
    effect: "reads",
    input: {
      folder: optionalKey(
        String.annotate({ description: "Default: this folder" }),
      ),
      offline: optionalKey(
        Boolean.annotate({
          description:
            "Send nothing, and use the database that osv-scanner has on this computer",
        }),
      ),
    },
    output: {
      lockFiles: Array(String),
      packages: Int,
      vulnerable: Array(Vulnerable).annotate({
        description: "At most 50, with the worst first",
      }),
      found: Int,
      more: Boolean,
      problems: Array(String),
    },
    errors: [ScanFailed],
  },
) {}
