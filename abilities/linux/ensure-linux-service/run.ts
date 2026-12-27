import { Effect, Schema } from "effect";
import { makeAskHosts } from "suco/hosts";
import { SYSTEMD } from "../_linux/index.ts";
import { EnsureLinuxService } from "./contract.ts";

const enabledStates = ["enabled", "enabled-runtime"];
const scriptFor = (
  unit: string,
  enabled: boolean,
  running: boolean,
) => `${SYSTEMD}
get() { ctl show --value "--property=$1" -- '${unit}'; }
state() { file=$(get UnitFileState); active=$(get ActiveState); printf '%s\\n' "$file" "$active"; }
id=$(get Id); loaded=$(get LoadState)
[ "$id $loaded" = '${unit} loaded' ] || fail 'No unit is loaded with exactly the name ${unit}'
state
case $file in ${enabledStates.join("|")}) boot=yes;; *) boot=no;; esac
if [ "$boot" != ${enabled ? "yes" : "no"} ]; then
  [ "$file" != enabled-runtime ] || set -- --runtime
  ctl ${enabled ? "enable" : "disable"} "$@" -- '${unit}'
fi
[ "$active" = ${running ? "active" : "inactive"} ] || ctl ${running ? "start" : "stop"} -- '${unit}'
state
`;

const { String } = Schema;
const decode = Schema.decodeUnknownEffect(
  Schema.Tuple([String, String, String, String]),
);

export const EnsureLinuxServiceImplementation = EnsureLinuxService.implement(
  Effect.map(
    makeAskHosts,
    (ask) =>
      ({ service, enabled, running, ...given }) =>
        ask({
          ...given,
          script: scriptFor(service, enabled, running),
          timeoutSeconds: 120,
          read: (stdout) =>
            Effect.map(
              decode(stdout.split("\n").slice(0, -1)),
              ([oldFile, oldActive, unitFileState, activeState]) => ({
                unitFileState,
                activeState,
                changed: oldFile !== unitFileState || oldActive !== activeState,
                matched:
                  enabledStates.includes(unitFileState) === enabled &&
                  activeState === (running ? "active" : "inactive"),
              }),
            ),
        }),
  ),
);
