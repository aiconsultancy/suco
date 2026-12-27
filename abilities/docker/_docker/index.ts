import { Effect, Schema } from "effect";
import { ScriptOptions, SshHosts } from "suco/hosts";

export const access = { hosts: SshHosts, sudo: ScriptOptions.fields.sudo };
export const upTo = (minimum: number, maximum: number, description: string) =>
  Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum, maximum })).annotate({
      description,
    }),
  );
export const oneContainer = {
  ...access,
  container: Schema.String.check(
    Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u),
    Schema.isMaxLength(255),
  ).annotate({ description: "Its exact name, and not an ID" }),
};

const LABEL = (key: string) =>
  `(index .Config.Labels "com.docker.compose.${key}")`;
/** Only these fields, because the variables of a container can have secrets. */
const FIELDS = `{"id":{{json .Id}},"name":{{json .Name}},"image":{{json .Config.Image}},"imageId":{{json .Image}},"state":{{json .State.Status}},"health":{{with index .State "Health"}}{{json .Status}}{{else}}null{{end}},"restarts":{{json .RestartCount}},"startedAt":{{json .State.StartedAt}},"ports":{{json (index .NetworkSettings "Ports")}},"project":{{json ${LABEL("project")}}},"service":{{json ${LABEL("service")}}}}`;

/** A command that fails stops a script, and what it printed says why. */
export const SHELL = `set -efu
export LC_ALL=C
inspect() { [ $# = 0 ] || docker container inspect --format '${FIELDS}' -- "$@"; }
`;

/** Docker also takes a part of an ID as a name. */
export const shellFor = (container: string) => `${SHELL}
if [ "$(docker container inspect --format '{{.Name}}' -- '${container}')" != '/${container}' ]; then
  echo 'No container has exactly the name ${container}' >&2
  exit 1
fi
`;

export const Container = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  image: Schema.String,
  imageId: Schema.String,
  state: Schema.String,
  health: Schema.NullOr(Schema.String),
  restarts: Schema.Int,
  startedAt: Schema.String,
  ports: Schema.Array(Schema.String).annotate({
    description: "Those that others can reach, as 0.0.0.0:8080->80/tcp",
  }),
  project: Schema.NullOr(Schema.String).annotate({
    description: "Of Docker Compose",
  }),
  service: Schema.NullOr(Schema.String),
});

const Port = Schema.Struct({ HostIp: Schema.String, HostPort: Schema.String });
const Inspected = Schema.Struct({
  ...Container.fields,
  ports: Schema.NullOr(
    Schema.Record(Schema.String, Port.pipe(Schema.Array, Schema.NullOr)),
  ),
});

/** Decode each line of a text. */
export const linesOf = <A>(line: Schema.Codec<A, unknown>, text: string) =>
  Schema.decodeEffect(line.pipe(Schema.fromJsonString, Schema.Array))(
    text.split("\n").filter(Boolean),
  );

/** Read what `inspect` printed. */
export const containersIn = (text: string) =>
  Effect.map(linesOf(Inspected, text), (all) =>
    all.map(({ name, ports, ...one }) => ({
      ...one,
      name: name.replace(/^\//u, ""),
      ports: Object.entries(ports ?? {}).flatMap(([port, open]) =>
        (open ?? []).map((at) => `${at.HostIp}:${at.HostPort}->${port}`),
      ),
    })),
  );
