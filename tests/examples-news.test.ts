import { expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  alertOf,
  ERROR,
  FALSE_KUBECTL,
  NEWS,
  examplesIn,
  startProject,
  startServices,
} from "./fixtures/examples.ts";

test("the examples compare alerts and errors with the last success", async () => {
  const { home, program, sh, run, variables, remove } = startProject();
  const { world, services, CRASHING, DOWN } = startServices();
  const address = `http://127.0.0.1:${services.port}`;
  Object.assign(variables, {
    PROMETHEUS_URL: address,
    NTFY_URL: address,
    NTFY_ACCESS_TOKEN: "fake-private-token",
    SENTRY_URL: address,
    SENTRY_TOKEN: "token-of-nobody",
  });
  const broken = "https://shop.invalid/ has a problem\n";
  const reported = `${broken}Sentry acme/1341191803\n`;
  const issues = () => readFileSync(join(home, "issues"), "utf8");
  try {
    program("kubectl", FALSE_KUBECTL);
    writeFileSync(join(home, "cluster"), "");
    writeFileSync(join(home, "issues"), broken);
    await sh(`set -e
      git init -q -b main
      for set in github prometheus kubernetes messages sentry; do suco add $set --project; done
      suco trust check-namespace send-new-alerts report-new-errors`);
    for (const [, preview = ""] of NEWS.matchAll(
      /`(suco run (?:read-prometheus-status|find-sentry-issues)[^`]*)`/gu,
    )) {
      await sh(preview);
    }
    expect(world.messages).toEqual([]);
    expect(issues()).toBe(broken);
    for (const { command, result } of examplesIn(NEWS)) {
      expect(JSON.parse(await sh(command))).toEqual(JSON.parse(result));
    }
    const both = '{"context":"prod","topic":"shop-alerts-x7Kq"}';
    await sh(`suco run send-new-alerts --input '${both}'`);
    expect(readFileSync(join(home, "bodies"), "utf8")).toBe(
      `${ERROR.permalink}\n`,
    );
    expect(issues()).toBe(reported);
    // An agent sees which of them only look.
    for (const [name, effect] of Object.entries({
      "check-namespace": "reads",
      "send-new-alerts": "destroys",
      "report-new-errors": "writes",
    })) {
      expect(JSON.parse(await sh(`suco show ${name}`))).toMatchObject({
        effect,
      });
    }

    const crashing =
      "KubePodCrashLooping: API keeps restarting\nPod api-7d9f: CrashLoopBackOff\nDeployment api: MinimumReplicasUnavailable";
    const message = {
      topic: "shop-alerts-x7Kq",
      title: "New alerts",
      message: `${crashing}\nHostDown: db:9100 is down`,
    };
    expect(world.messages).toEqual([message]);
    const send = (alerts: typeof world.alerts) => {
      world.alerts = alerts;
      return sh(
        `suco run send-new-alerts --input '{"context":"prod","topic":"shop-alerts-x7Kq"}'`,
      );
    };
    // One ends, and nobody hears of it. Then it is back, and only this one is new.
    await send([DOWN]);
    expect(world.messages).toHaveLength(1);
    // Prometheus has just started, so nobody knows what fires.
    await expect(
      send([{ ...DOWN, health: "unknown", alerts: [] }]),
    ).rejects.toThrow("WorkflowFailed");
    await send([DOWN]);
    expect(world.messages).toHaveLength(1);
    // If the message does not go out, the next call sends it.
    world.isBusy = true;
    await expect(send([CRASHING, DOWN])).rejects.toThrow("429");
    world.isBusy = false;
    // The alert is there also without the cluster.
    rmSync(join(home, "cluster"));
    await send([DOWN, CRASHING]);
    expect(world.messages.slice(1)).toEqual([
      {
        ...message,
        message:
          "KubePodCrashLooping: API keeps restarting\nCluster unavailable",
      },
    ]);
    // A label can be no name of a namespace, and there can be more than a message has room for.
    const many = Array.from({ length: 60 }, (_, i) =>
      alertOf("firing", { alertname: `Disk${i}`, namespace: "Not_One" }),
    );
    await expect(send(many)).rejects.toThrow("Incomplete Prometheus");
    await expect(
      send(
        many.map((one, i) => ({
          ...one,
          alerts: [],
          health: i === 59 ? "unknown" : "err",
        })),
      ),
    ).rejects.toThrow("Incomplete Prometheus");
    await send([DOWN, CRASHING]);
    expect(world.messages).toHaveLength(2);
    await send(many.slice(0, 50));
    const last = world.messages.at(-1);
    expect(last).toMatchObject({
      message: expect.stringMatching(
        /^Disk0: alertname=Disk0, namespace=Not_One\n[^]*\nAnd \d+ more$/u,
      ),
    });
    expect(JSON.stringify(last).length).toBeLessThan(1400);
    await send([
      alertOf(
        "firing",
        { alertname: "TOKEN=n0body" },
        { summary: "   ", description: "TOKEN=n0body" },
      ),
    ]);
    expect(world.messages.at(-1)).toMatchObject({
      message: "TOKEN=<hidden>: TOKEN=<hidden>",
    });
    const emoji = alertOf(
      "firing",
      { alertname: "Face" },
      { summary: "😀".repeat(1300) },
    );
    delete variables["NTFY_ACCESS_TOKEN"];
    await expect(send([emoji])).rejects.toThrow("NTFY_ACCESS_TOKEN");
    variables["NTFY_ACCESS_TOKEN"] = "fake-private-token";
    await send([emoji]);
    expect(world.messages.at(-1)).toMatchObject({
      message: `Face: ${"😀".repeat(993)}…`,
    });
    const joined = alertOf(
      "firing",
      { alertname: "Family" },
      { summary: "👩‍💻".repeat(500) },
    );
    await expect(send([joined])).rejects.toThrow("4096");

    expect(new Set(world.asked)).toEqual(new Set(["age:-24h project:shop"]));
    const report = async (project: string, ...errors: typeof world.errors) => {
      world.errors = errors;
      return run("report-new-errors", {
        organization: "acme",
        project,
        repository: "acme/shop",
      });
    };
    const closed = reported.replace("Sentry", "closed: Sentry");
    writeFileSync(join(home, "issues"), closed);
    const other = { ...ERROR, id: "7", shortId: "SHOP-7" };
    const known = { id: ERROR.id };
    expect(
      await report("shop", ERROR, { ...other, status: "resolved" }),
    ).toEqual({ errors: [known], known: [ERROR.id], more: false });
    expect(issues()).toBe(closed);
    await report("shop");
    world.next = [{ ...other, id: "8" }];
    writeFileSync(join(home, "refuse"), "");
    await expect(report("shop", ERROR, other)).rejects.toThrow("429");
    expect(issues()).toBe(`${closed}Sentry acme/7\n`);
    rmSync(join(home, "refuse"));
    expect(
      await report("shop", { ...ERROR, shortId: "RENAMED" }, other),
    ).toMatchObject({ known: [ERROR.id, "7", "8"] });
    expect(issues()).toBe(`${closed}Sentry acme/7\nSentry acme/8\n`);
  } finally {
    await services.stop(true);
    remove();
  }
}, 60_000);
