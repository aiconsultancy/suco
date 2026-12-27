import { Schema } from "effect";
import { Ability } from "suco";
import { RequestFailed } from "suco/http";
import { KNOWN, ScanFailed } from "../_vulnerabilities/osv.ts";

const { Literals, NonEmptyString, NullOr, optionalKey, String, Struct } =
  Schema;
/** The names of OSV. */
const Ecosystem = Literals([
  "npm",
  "PyPI",
  "crates.io",
  "Go",
  "Maven",
  "NuGet",
  "RubyGems",
]);
const Newest = Struct({
  version: String,
  publishedAt: NullOr(String),
  deprecated: NullOr(String),
});

export class CheckPackageSafety extends Ability("check-package-safety", {
  description:
    "Can I add this package to a project? Ask before you install a new one. Says if OSV knows this version as malware, which vulnerabilities it has and which version fixes them, and when the newest version came out. If OSV knows nothing, this does not prove that it is safe, above all if the newest version is only some days old. HTTP 404 says that there is no such public package: its name is wrong or made up, or somebody took it away. The name goes to osv.dev and deps.dev.",
  effect: "reads",
  input: {
    ecosystem: Ecosystem,
    name: NonEmptyString.annotate({
      description:
        "Such as @nestjs/core, golang.org/x/net or org.springframework:spring-core",
    }),
    version: optionalKey(
      NonEmptyString.annotate({ description: "Default: the newest one" }),
    ),
  },
  output: {
    version: String,
    newest: NullOr(Newest).annotate({
      description:
        "null if there is no such public package any more. Then do not add it",
    }),
    ...KNOWN,
  },
  errors: [RequestFailed, ScanFailed],
}) {}
