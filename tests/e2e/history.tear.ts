import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { assert, choice, expect, host, test } from "@anomaly/tear/mbt";
import { Schema } from "effect";
import { holdLock, Outcome, runCommand, Server } from "./program.ts";

/**
 * Two MCP servers and the CLI share one run history, in any order and at the
 * same time. Each is a real process, and any of them can stop or be killed.
 */

type Agent = "a" | "b";
type Act =
  | { readonly op: "run"; readonly on: Agent | "cli"; readonly good: boolean }
  | { readonly op: "inspect"; readonly on: Agent }
  | {
      readonly op: "restart";
      readonly on: Agent;
      readonly how: "close" | "kill";
    }
  | { readonly op: "lock"; readonly millis: number };

/** `by` is the process that did it. */
const Reply = Schema.Struct({ by: Schema.String, outcome: Outcome });
type Reply = typeof Reply.Type;

interface Run {
  readonly on: Agent | "cli";
  readonly good: boolean;
  readonly step: number;
  /** The process that ran it, once it has returned. */
  by: string | null;
}
interface State {
  runs: Array<Run>;
  /** The step in which each process stopped in order. */
  stopped: Record<string, number>;
  /** The runs that an agent saw complete, by id, and in which step. */
  seen: Record<string, { readonly text: string; readonly step: number }>;
}

const History = Schema.Struct({
  runs: Schema.Array(
    Schema.Struct({
      rootId: Schema.String,
      steps: Schema.Array(
        Schema.Struct({ ability: Schema.String, status: Schema.String }),
      ),
    }),
  ),
});

const GOOD =
  "check-hosts succeeded, validate-config succeeded, write-file succeeded";
const BAD = "check-hosts failed, validate-config failed";

class Machine {
  readonly #agents: Record<Agent, Server>;
  #started = 0;
  #locked = Promise.resolve();

  constructor(readonly directory: string) {
    this.#agents = { a: this.#start("a"), b: this.#start("b") };
  }

  #start(agent: string) {
    this.#started += 1;
    return new Server(`${agent}${this.#started}`, this.directory);
  }

  async act(action: Act): Promise<Reply> {
    if (action.op === "lock") {
      // One at a time: SQLite would stop this process while it waits.
      this.#locked = this.#locked.then(() =>
        holdLock(this.directory, action.millis),
      );
      await this.#locked;
      return { by: "lock", outcome: { ok: null } };
    }
    if (action.op === "run") {
      const input = {
        configPath: `${this.directory}/${action.good ? "hosts" : "none"}.yml`,
        reportPath: `${this.directory}/report.json`,
      };
      if (action.on === "cli") {
        this.#started += 1;
        const by = `cli${this.#started}`;
        return {
          by,
          outcome: await runCommand("check-hosts", input, this.directory),
        };
      }
      const server = this.#agents[action.on];
      return {
        by: server.id,
        outcome: await server.call("check-hosts", input),
      };
    }
    const server = this.#agents[action.on];
    if (action.op === "inspect") {
      return {
        by: server.id,
        outcome: await server.call("inspect-runs", { ability: "check-hosts" }),
      };
    }
    this.#agents[action.on] = this.#start(action.on);
    return { by: server.id, outcome: await server.stop(action.how) };
  }

  async close() {
    await Promise.all(
      Object.values(this.#agents).map((server) => server.stop("kill")),
    );
    await rm(this.directory, { recursive: true });
  }
}

const machine = host<Machine, Act, Reply, null>({
  open: async () => {
    const directory = await mkdtemp(`${tmpdir()}/suco-e2e-`);
    await Bun.write(`${directory}/hosts.yml`, "hosts: []\n");
    const app = new Machine(directory);
    await app.act({ op: "inspect", on: "a" });
    return app;
  },
  act: (app, action) => app.act(action),
  observe: () => null,
  close: (app) => app.close(),
});

/** Check what an agent sees against what must be, and can be, in the history. */
const checkHistory = (
  state: State,
  step: number,
  by: string,
  seen: typeof History.Type,
) => {
  const sure = state.runs.filter(
    (run) =>
      run.step < step &&
      run.by !== null &&
      (run.by === by || (state.stopped[run.by] ?? step) < step),
  );
  const shown = seen.runs.map(({ rootId, steps }) => ({
    rootId,
    text: steps.map((run) => `${run.ability} ${run.status}`).join(", "),
  }));
  const ids = new Set(shown.map(({ rootId }) => rootId));
  expect(ids.size, "no-run-twice").toEqual(shown.length);

  const complete = shown.filter(({ text }) => text === GOOD || text === BAD);
  const partial = shown.filter((run) => !complete.includes(run));
  // Runs of the same step can be partial: they are still going on.
  assert(
    partial.length <= state.runs.length - sure.length,
    "no-partial-run",
    partial.map(({ text }) => text).join(" | "),
  );
  for (const good of [true, false]) {
    const count = complete.filter(
      ({ text }) => (text === GOOD) === good,
    ).length;
    const all = state.runs.filter((run) => run.good === good).length;
    assert(count <= all, "no-unknown-run", `${count} of ${all}`);
  }
  assert(
    shown.length >= Math.min(5, sure.length),
    "no-lost-run",
    `${shown.length} shown, ${sure.length} sure`,
  );
  for (const { rootId, text } of shown) {
    const before = state.seen[rootId];
    // In one step, an agent can see a run before another agent does.
    if (before !== undefined && before.step < step) {
      expect(text, "no-changed-run").toEqual(before.text);
    }
  }
  // The history shows the last five, so with more runs these can be gone.
  if (state.runs.length <= 5) {
    assert(
      complete.length >= sure.length,
      "no-incomplete-run",
      shown.map(({ text }) => text).join(" | "),
    );
    for (const [rootId, before] of Object.entries(state.seen)) {
      assert(
        ids.has(rootId) || before.step === step,
        "no-forgotten-run",
        rootId,
      );
    }
  }
  for (const { rootId, text } of complete) {
    state.seen[rootId] ??= { text, step };
  }
};

export default test<Act, State, { machine: typeof machine }>({
  id: "shared-history",
  description: "Several processes share one run history",
  maxSteps: 8,
  concurrency: 3,
  hosts: { machine },
  state: () => ({ runs: [], stopped: {}, seen: {} }),
  choices: () => [
    choice<Act>({ op: "run", on: "a", good: true }, 3),
    choice<Act>({ op: "run", on: "a", good: false }, 2),
    choice<Act>({ op: "run", on: "b", good: true }, 3),
    choice<Act>({ op: "run", on: "cli", good: true }, 6),
    choice<Act>({ op: "inspect", on: "a" }, 4),
    choice<Act>({ op: "inspect", on: "b" }, 4),
    choice<Act>({ op: "restart", on: "a", how: "close" }, 2),
    choice<Act>({ op: "restart", on: "b", how: "kill" }, 1),
    // Suco loses a write that waits for a second, and three of these can follow.
    choice<Act>({ op: "lock", millis: 100 }, 1),
  ],
  act(w, action) {
    if (action.op === "run") {
      const { on, good } = action;
      w.state.runs.push({ on, good, step: w.step, by: null });
    }
    w.hosts.machine.send(action);
  },
  reply(w, sent, reply) {
    const { state, step } = w;
    const { op } = sent.action;
    const { by, outcome } = Schema.decodeUnknownSync(Reply)(reply);
    if (outcome !== "stopped" && "broken" in outcome) {
      assert(false, "always-answers", outcome.broken);
    }
    if (op === "restart" && sent.action.how === "close") {
      state.stopped[by] = step;
    }
    if (op === "run") {
      const { good, on } = sent.action;
      const returned = outcome !== "stopped";
      const run = state.runs.find(
        (one) =>
          one.on === on &&
          one.good === good &&
          one.step === step &&
          one.by === null,
      );
      if (run !== undefined && returned) {
        run.by = by;
      }
      if (on === "cli") {
        state.stopped[by] = step;
      }
      if (returned) {
        expect(outcome, "right-result").toEqual(
          good
            ? { ok: { reachable: [], unreachable: [] } }
            : { error: { _tag: "ConfigUnreadable" } },
        );
      }
    }
    if (op === "inspect" && outcome !== "stopped") {
      assert("ok" in outcome, "history-available", JSON.stringify(outcome));
      checkHistory(
        state,
        step,
        by,
        Schema.decodeUnknownSync(Schema.Struct({ ok: History }))(outcome).ok,
      );
    }
  },
});
