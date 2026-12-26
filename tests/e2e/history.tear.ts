import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, choice, expect, host, test } from "@anomaly/tear/mbt";
import { Schema } from "effect";
import { holdLock, Outcome, runCli, runCommand, Server } from "./program.ts";

/**
 * Two MCP servers and the CLI share one run history, ability state, and kept
 * results, in any order and at the same time. Any process can stop or be killed.
 */

type Agent = "a" | "b";
type Act =
  | { readonly op: "run"; readonly on: Agent | "cli"; readonly good: boolean }
  | { readonly op: "inspect"; readonly on: Agent }
  | { readonly op: "inc"; readonly on: Agent | "cli" }
  | { readonly op: "results"; readonly on: Agent }
  | { readonly op: "state"; readonly clear: boolean }
  | {
      readonly op: "restart";
      readonly on: Agent;
      readonly how: "close" | "kill";
    }
  | {
      readonly op: "lock";
      readonly millis: number;
      readonly file: "history.sqlite" | "state.sqlite";
    };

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
  /** Totals observed from `tally` since the last clear. */
  seenTotals: Array<number>;
  maxTotal: number;
  clearedInStep: number;
  incsInStep: number;
  lastStep: number;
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
const Total = Schema.Struct({ total: Schema.Int });
const Results = Schema.Struct({
  results: Schema.Array(Schema.Struct({ output: Total })),
});
const StateOut = Schema.Struct({
  scope: Schema.Literal("project"),
  state: Schema.NullOr(Total),
  results: Schema.Array(Schema.Struct({ output: Total })),
});

const GOOD =
  "check-hosts succeeded, validate-config succeeded, replace-file succeeded";
const BAD = "check-hosts failed, validate-config failed";

const TALLY_CONTRACT = `import { Schema } from "effect";
import { Ability, StateUnavailable } from "suco";
export class Tally extends Ability("tally", {
  description: "Count calls with state and kept results.",
  effect: "writes",
  input: {},
  output: { total: Schema.Int },
  errors: [StateUnavailable],
  state: { fields: { total: Schema.Int }, initial: { total: 0 } },
  keepResults: 3,
}) {}\n`;

const TALLY_LIVE = `import { Effect } from "effect";
import { Tally } from "./contract.ts";
export const TallyImplementation = Tally.implement(
  Effect.succeed((_, { modify }) =>
    modify(({ total }) => {
      const next = { total: total + 1 };
      return [next, next] as const;
    }),
  ),
);\n`;

class Machine {
  readonly #agents: Record<Agent, Server>;
  readonly #options: {
    readonly cwd: string;
    readonly env: Readonly<Record<string, string>>;
  };
  #started = 0;
  #locked = Promise.resolve();

  constructor(readonly directory: string) {
    const home = join(directory, "home");
    const tally = join(home, ".agents/abilities/tally");
    mkdirSync(tally, { recursive: true });
    writeFileSync(join(tally, "contract.ts"), TALLY_CONTRACT);
    writeFileSync(join(tally, "run.ts"), TALLY_LIVE);
    this.#options = {
      cwd: directory,
      env: { HOME: home, XDG_STATE_HOME: join(home, ".local/state") },
    };
    this.#agents = { a: this.#start("a"), b: this.#start("b") };
  }

  #start(agent: string) {
    this.#started += 1;
    return new Server(
      `${agent}${this.#started}`,
      this.directory,
      this.#options,
    );
  }

  async act(action: Act): Promise<Reply> {
    if (action.op === "lock") {
      // One at a time: SQLite would stop this process while it waits.
      this.#locked = this.#locked.then(() =>
        holdLock(this.directory, action.millis, action.file),
      );
      await this.#locked;
      return { by: "lock", outcome: { ok: null } };
    }
    if (action.op === "state") {
      const args = ["state", "tally", ...(action.clear ? ["--clear"] : [])];
      return {
        by: "cli",
        outcome: await runCli(args, this.directory, this.#options),
      };
    }
    if (action.op === "inc") {
      if (action.on === "cli") {
        return {
          by: "cli",
          outcome: await runCommand("tally", {}, this.directory, this.#options),
        };
      }
      const server = this.#agents[action.on];
      return { by: server.id, outcome: await server.call("tally", {}) };
    }
    if (action.op === "results") {
      const server = this.#agents[action.on];
      return {
        by: server.id,
        outcome: await server.call("read-results", {
          ability: "tally",
          limit: 10,
        }),
      };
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
          outcome: await runCommand(
            "check-hosts",
            input,
            this.directory,
            this.#options,
          ),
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
    await Promise.all([
      app.act({ op: "inspect", on: "a" }),
      app.act({ op: "results", on: "b" }),
    ]);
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
    if (before !== undefined && before.step < step) {
      expect(text, "no-changed-run").toEqual(before.text);
    }
  }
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
  id: "shared-history-and-state",
  description: "Several processes share run history, state, and kept results",
  maxSteps: 9,
  concurrency: 3,
  hosts: { machine },
  state: () => ({
    runs: [],
    stopped: {},
    seen: {},
    seenTotals: [],
    maxTotal: 0,
    clearedInStep: -1,
    incsInStep: 0,
    lastStep: -1,
  }),
  choices: () => [
    choice<Act>({ op: "run", on: "a", good: true }, 3),
    choice<Act>({ op: "run", on: "a", good: false }, 2),
    choice<Act>({ op: "run", on: "b", good: true }, 3),
    choice<Act>({ op: "run", on: "cli", good: true }, 4),
    choice<Act>({ op: "inspect", on: "a" }, 3),
    choice<Act>({ op: "inspect", on: "b" }, 3),
    choice<Act>({ op: "inc", on: "a" }, 4),
    choice<Act>({ op: "inc", on: "b" }, 4),
    choice<Act>({ op: "inc", on: "cli" }, 3),
    choice<Act>({ op: "results", on: "a" }, 3),
    choice<Act>({ op: "state", clear: false }, 2),
    choice<Act>({ op: "state", clear: true }, 1),
    choice<Act>({ op: "restart", on: "a", how: "close" }, 2),
    choice<Act>({ op: "restart", on: "b", how: "kill" }, 1),
    choice<Act>({ op: "lock", millis: 100, file: "history.sqlite" }, 1),
    choice<Act>({ op: "lock", millis: 60, file: "state.sqlite" }, 2),
  ],
  act(w, action) {
    if (w.step !== w.state.lastStep) {
      w.state.lastStep = w.step;
      w.state.incsInStep = 0;
    }
    if (action.op === "run") {
      const { on, good } = action;
      w.state.runs.push({ on, good, step: w.step, by: null });
    } else if (action.op === "state" && action.clear) {
      w.state.clearedInStep = w.step;
      w.state.seenTotals = [];
      w.state.maxTotal = w.state.incsInStep;
    } else if (action.op === "inc") {
      w.state.incsInStep += 1;
      w.state.maxTotal += 1;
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
    if (op === "inc" && outcome !== "stopped") {
      assert("ok" in outcome, "inc-succeeds", JSON.stringify(outcome));
      const { total } = Schema.decodeUnknownSync(Total)(outcome.ok);
      assert(total >= 1, "positive-total", String(total));
      if (state.clearedInStep !== step) {
        assert(
          !state.seenTotals.includes(total),
          "no-lost-update",
          `duplicate total ${String(total)}`,
        );
        assert(
          total <= state.maxTotal,
          "bounded-total",
          `${String(total)} > ${String(state.maxTotal)}`,
        );
        state.seenTotals.push(total);
      }
    }
    if (op === "results" && outcome !== "stopped") {
      assert("ok" in outcome, "results-available", JSON.stringify(outcome));
      const { results } = Schema.decodeUnknownSync(Results)(outcome.ok);
      assert(results.length <= 3, "keep-results-cap", String(results.length));
    }
    if (op === "state" && outcome !== "stopped") {
      assert("ok" in outcome, "state-available", JSON.stringify(outcome));
      const shown = Schema.decodeUnknownSync(StateOut)(outcome.ok);
      assert(
        shown.results.length <= 3,
        "state-results-cap",
        String(shown.results.length),
      );
      if (sent.action.clear && state.incsInStep === 0) {
        expect(shown.state, "clear-resets-state").toEqual(null);
        expect(shown.results, "clear-resets-results").toEqual([]);
      }
    }
  },
});
