import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { hostsOutput } from "suco/hosts";
import { access, Container, upTo } from "../_docker/index.ts";

const Id = Schema.NullOr(Schema.String);

export class UpdateDockerCompose extends Ability("update-docker-compose", {
  description:
    "Get the newest images for one existing Docker Compose project, start its services with them and wait until they are ready. It uses the files that the project was started with. Gives the old image IDs, to go back by hand.",
  effect: "destroys",
  input: {
    ...access,
    project: Schema.String.check(
      Schema.isPattern(/^[a-z0-9][a-z0-9_-]*$/u),
      Schema.isMaxLength(128),
    ).annotate({
      description: "Its exact name, as in `read-docker-inventory`",
    }),
    waitSeconds: upTo(5, 300, "Default: 60"),
  },
  output: hostsOutput({
    ready: Schema.Boolean.annotate({
      description:
        "True if each service runs, is healthy if it has a check, or has ended well",
    }),
    problem: Schema.optionalKey(
      Schema.String.annotate({
        description: "What Compose said if it failed. Some can have changed",
      }),
    ),
    images: Schema.Array(
      Schema.Struct({
        service: Schema.NullOr(Schema.String),
        before: Id,
        after: Id,
      }),
    ).annotate({ description: "The IDs of the image of each service" }),
    containers: Schema.Array(Container),
  }),
  errors: [CommandFailed],
}) {}
