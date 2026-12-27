import { Effect, Schema } from "effect";
import { makeAskHosts } from "suco/hosts";
import { linesIn, restartIn, SHELL, systemIn } from "../_nix/index.ts";
import { ReadNixosSystems, Systems } from "./contract.ts";

/** Not each configuration says its commit. A service that starts again and again is not `failed`. */
const SCRIPT = `${SHELL}
profile=/nix/var/nix/profiles/system
describe running /run/current-system
echo "revision $(/run/current-system/sw/bin/nixos-version --configuration-revision 2>/dev/null)"
describe profile $profile
needs_restart $profile
units=$(systemctl list-units --state=failed,auto-restart --plain --no-legend --full --no-pager)
echo "$units" | awk 'NF { print "failedUnit", $1 }'
for link in $profile-*-link; do
  [ -e "$link" ] || continue
  number=\${link#"$profile-"}
  time=$(date -u -d "@$(stat -c %Y "$link")" +%Y-%m-%dT%H:%M:%SZ)
  describe "generation \${number%-link} $time" "$link"
done
`;

const read = (stdout: string) =>
  Schema.decodeUnknownEffect(Systems)({
    running: systemIn(stdout, "running"),
    revision: linesIn(stdout, "revision").join("") || null,
    profile: systemIn(stdout, "profile"),
    needsRestart: restartIn(stdout),
    failedUnits: linesIn(stdout, "failedUnit"),
    generations: linesIn(stdout, "generation")
      .map((line) => {
        const [number, time, path, ...rest] = line.split(" ");
        return { number: Number(number), time, path, version: rest.join(" ") };
      })
      .toSorted((a, b) => b.number - a.number),
  });

export const ReadNixosSystemsImplementation = ReadNixosSystems.implement(
  Effect.map(
    makeAskHosts,
    (ask) =>
      ({ hosts }) =>
        ask({ hosts, script: SCRIPT, timeoutSeconds: 60, read }),
  ),
);
