import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { hostsOutput } from "suco/hosts";
import { Container, oneContainer, upTo } from "../_docker/index.ts";

export class RestartDockerContainer extends Ability(
  "restart-docker-container",
  {
    description:
      "Restart one exact Docker container and check that it still runs after a short wait. Returns its state, health and restart count on this computer or over SSH.",
    effect: "destroys",
    input: { ...oneContainer, observeSeconds: upTo(1, 30, "Default: 5") },
    output: hostsOutput({ container: Container, stayedUp: Schema.Boolean }),
    errors: [CommandFailed],
  },
) {}
