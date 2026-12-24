import { expect, test } from "bun:test";
import { DateTime, Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { CreateSubspaceIssue } from "../src/create-subspace-issue/contract.ts";
import { FindSubspaceDecisions } from "../src/find-subspace-decisions/contract.ts";
import { FindSubspaceProjects } from "../src/find-subspace-projects/contract.ts";
import { PostSubspaceProjectUpdate } from "../src/post-subspace-project-update/contract.ts";
import { ProposeSubspaceDecision } from "../src/propose-subspace-decision/contract.ts";
import { ReadSubspaceDecision } from "../src/read-subspace-decision/contract.ts";
import { connected } from "./fixtures/subspace-abilities.ts";
import { subspaceServer } from "./fixtures/subspace.ts";

test("projects are found, and an update sets their health", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { url, sent } = yield* subspaceServer;
      yield* Effect.gen(function* () {
        const findProjects = yield* FindSubspaceProjects;
        const postUpdate = yield* PostSubspaceProjectUpdate;

        const { projects, next } = yield* findProjects({});
        expect(projects.map(({ key }) => key)).toEqual(["NAV", "OPS"]);
        expect(next).toBeNull();
        expect(yield* findProjects({ status: "paused" })).toMatchObject({
          projects: [],
        });

        const update = yield* postUpdate({
          project: "NAV",
          health: "atRisk",
          body: "Waiting for disks",
          agent: "Claude Opus 5.6",
        });
        expect(Object.keys(update)).toEqual(["id", "createdAt"]);
        expect(sent).toEqual([
          {
            health: "atRisk",
            body: "**On behalf of Ada (Claude Opus 5.6):**\n\nWaiting for disks",
          },
        ]);
        expect(yield* findProjects({ query: "nav" })).toMatchObject({
          projects: [{ key: "NAV", health: "atRisk" }],
        });
      }).pipe(Effect.provide(connected(url)));
    }).pipe(Effect.scoped),
  ));

test("a decision is proposed to the user, and then read with the answer", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { url, issues, decisions, sent, server } = yield* subspaceServer;
      yield* Effect.gen(function* () {
        const findDecisions = yield* FindSubspaceDecisions;
        const propose = yield* ProposeSubspaceDecision;
        const readDecision = yield* ReadSubspaceDecision;
        const createIssue = yield* CreateSubspaceIssue;
        // The first minutes of a day, when it is still yesterday west of here.
        yield* DateTime.makeZonedUnsafe(
          { year: 2026, month: 1, day: 2, minute: 5 },
          { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
        ).pipe(DateTime.toEpochMillis, TestClock.setTime);
        yield* createIssue({
          project: "NAV",
          title: "Disk is full",
          summary: "On db-1",
        });

        const options = [
          { id: "add-disk", label: "Add a disk", description: "Costs more" },
          { id: "delete-logs", label: "Delete old logs" },
        ];
        const proposal = yield* propose({
          project: "NAV",
          title: "How do we get space?",
          decision: "Add a disk",
          why: "We need the logs",
          choices: { options, recommended: "add-disk" },
          issues: ["NAV-1"],
        });
        expect(proposal).toMatchObject({
          identifier: "D-00001-NAV",
          status: "proposed",
          decidedOn: "2026-01-02",
        });
        expect(sent.at(-1)).toMatchObject({
          decision: "**On behalf of Ada (Suco):**\n\nAdd a disk",
          why: "We need the logs",
          assigneeId: "00000000-0000-4000-8000-0000000000aa",
          issueIds: [issues[0]?.id],
          choices: { recommendedOptionId: "add-disk" },
        });

        const waiting = yield* findDecisions({ mine: true });
        expect(waiting).toEqual({ decisions: [proposal], next: null });

        const decision = proposal.identifier;
        const open = yield* readDecision({ decision });
        expect(open).toMatchObject({ ...proposal, context: "", options });
        expect(open.answer).toEqual({ option: null, other: null, notes: null });

        Object.assign(decisions[0] ?? {}, {
          status: "accepted",
          selectedOptionId: "delete-logs",
          answerNotes: "Keep one week",
        });
        expect(yield* readDecision({ decision })).toMatchObject({
          status: "accepted",
          answer: { option: "delete-logs", notes: "Keep one week" },
        });

        // Subspace gives the question of such an agent to the owner of the main issue.
        server.kind = "agent";
        yield* createIssue({ project: "OPS", title: "One", summary: "One" });
        yield* createIssue({ project: "OPS", title: "Two", summary: "Two" });
        const own = yield* propose({
          project: "OPS",
          title: "Which?",
          decision: "This",
          issues: ["OPS-2", "OPS-1"],
        });
        expect(sent.at(-1)).toMatchObject({
          decision: "This",
          primaryIssueId: issues[2]?.id,
          issueIds: [issues[2]?.id, issues[1]?.id],
        });

        for (const [search, found] of [
          [{}, [own.identifier, proposal.identifier]],
          [{ mine: true }, [proposal.identifier]],
          [{ project: "OPS" }, [own.identifier]],
          [{ issue: "OPS-1" }, [own.identifier]],
          [{ status: "proposed" }, [own.identifier]],
          [{ query: "get space" }, [proposal.identifier]],
        ] as const) {
          const { decisions: list } = yield* findDecisions(search);
          expect(list.map(({ identifier }) => identifier)).toEqual([...found]);
        }
      }).pipe(Effect.provide(connected(url)));
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  ));

test("a proposal can only recommend one of its own options", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const decode = Schema.decodeUnknownEffect(
        ProposeSubspaceDecision.contract.input,
      );
      const proposal = {
        project: "NAV",
        title: "How do we get space?",
        decision: "Add a disk",
        choices: {
          options: [
            { id: "add-disk", label: "Add a disk" },
            { id: "delete-logs", label: "Delete logs" },
          ],
          recommended: "buy-a-boat",
        },
      };
      const { message } = yield* Effect.flip(decode(proposal));
      expect(message).toContain("the `id` of an option");
    }),
  ));
