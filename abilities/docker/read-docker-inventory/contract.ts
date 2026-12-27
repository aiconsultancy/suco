import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { hostsOutput } from "suco/hosts";
import { access, Container } from "../_docker/index.ts";

export const MOST = 100;

export class ReadDockerInventory extends Ability("read-docker-inventory", {
  description:
    "List running and stopped Docker containers with their Compose project, state, health, restarts, ports and image. Show Docker disk use on this computer or on several SSH hosts.",
  effect: "reads",
  input: access,
  output: hostsOutput({
    containers: Schema.Array(Container),
    more: Schema.Boolean.annotate({
      description: `True if there are more than ${String(MOST)} containers`,
    }),
    disk: Schema.Array(
      Schema.Struct({
        type: Schema.String,
        count: Schema.Int,
        active: Schema.Int,
        size: Schema.String,
        reclaimable: Schema.String,
      }),
    ),
  }),
  errors: [CommandFailed],
}) {}
