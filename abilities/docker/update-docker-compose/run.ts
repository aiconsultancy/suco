import { Array, Effect, Schema } from "effect";
import { makeAskHosts } from "suco/hosts";
import { containersIn, SHELL } from "../_docker/index.ts";
import { UpdateDockerCompose } from "./contract.ts";

const label = (name: string) => `{{.Label "com.docker.compose.${name}"}}`;

/**
 * Compose writes the files of a project in the labels of its containers. Only the services that are
 * there get an update, so one of a profile that is off stays off.
 */
const scriptFor = (project: string, waitSeconds: number) => `${SHELL}
unset COMPOSE_PROFILES COMPOSE_ENV_FILES COMPOSE_FILE
export COMPOSE_REMOVE_ORPHANS=false
mine() { docker container ls --all --no-trunc --filter 'label=com.docker.compose.project=${project}' --filter label=com.docker.compose.oneoff=False "$@"; }
files=$(mine --format '${label("project.working_dir")}|${label("project.config_files")}|${label("project.environment_file")}' | sort -u)
if [ -z "$files" ]; then
  echo 'Docker has no container of the project ${project}' >&2
  exit 1
elif [ "$(echo "$files" | wc -l)" != 1 ]; then
  echo "The containers of this project come from different files: $files" >&2
  exit 1
fi
services=$(mine --format '${label("service")}' | sort -u)
folder=\${files%%|*} files=\${files#*|}
set -- --project-name '${project}' --project-directory "$folder"
IFS=,
for file in \${files%%|*}; do set -- "$@" --file "$file"; done
for file in \${files#*|}; do set -- "$@" --env-file "$file"; done
unset IFS

log=$(mktemp)
trap 'rm -f "$log"' EXIT
trap 'exit 1' HUP INT TERM
inspect $(mine --quiet)
echo after
ready=no
if docker compose "$@" pull --quiet --policy always --ignore-buildable $services >"$log" 2>&1 &&
  docker compose "$@" up --detach --no-build --pull never $services >"$log" 2>&1; then
  : >"$log"
  end=$(($(date +%s) + ${String(waitSeconds)}))
  while [ $ready = no ] && [ "$(date +%s)" -lt $end ]; do
    states=$(docker compose "$@" ps --all --format '{{.State}} {{.Health}} {{.ExitCode}}' $services)
    if echo "$states" | grep -Evq '^(running (healthy)? 0|exited  0)$'; then sleep 1; else ready=yes; fi
  done
fi
inspect $(mine --quiet)
echo "ready $ready"
tail -c 2000 "$log"
`;

const PARTS =
  /^(?<before>.*?)^after\n(?<after>.*?)^ready (?<ready>yes|no)\n(?<problem>.*)$/msu;
const decode = Schema.decodeUnknownEffect(
  Schema.Struct({
    before: Schema.String,
    after: Schema.String,
    ready: Schema.String,
    problem: Schema.String,
  }),
);

const read = Effect.fnUntraced(function* (stdout: string) {
  const parts = yield* decode(PARTS.exec(stdout)?.groups);
  const problem = parts.problem.trim();
  const before = yield* containersIn(parts.before);
  const containers = yield* containersIn(parts.after);
  const idIn = (all: typeof containers, service: string | null) =>
    all.find((one) => one.service === service)?.imageId ?? null;
  const services = [...before, ...containers].map(({ service }) => service);
  return {
    ready: parts.ready === "yes",
    ...(problem === "" ? {} : { problem }),
    images: Array.dedupe(services).map((service) => ({
      service,
      before: idIn(before, service),
      after: idIn(containers, service),
    })),
    containers,
  };
});

export const UpdateDockerComposeImplementation = UpdateDockerCompose.implement(
  Effect.map(
    makeAskHosts,
    (ask) =>
      ({ project, waitSeconds = 60, ...given }) =>
        ask({
          ...given,
          script: scriptFor(project, waitSeconds),
          timeoutSeconds: 900,
          read,
        }),
  ),
);
