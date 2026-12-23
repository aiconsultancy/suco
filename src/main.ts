#!/usr/bin/env bun
import { BunRuntime } from "@effect/platform-bun";
import { Effect } from "effect";
import { cli } from "./app/cli.ts";
import { appLayer } from "./app/layer.ts";

BunRuntime.runMain(cli.pipe(Effect.provide(appLayer)));
