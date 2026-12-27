import { Config, Effect, Redacted, Schedule, Schema } from "effect";
import { within } from "../_browser/browser.ts";
import { failed } from "../_browser/contract.ts";
import { makeOpenBrowser } from "../_browser/page.ts";
import { ACT, FOCUS, SHOWS } from "../_browser/scripts.ts";
import { RunBrowserSteps, type Step, StepsUncertain } from "./contract.ts";

/** As it is in a text, in an address and in JSON. */
const formsOf = (password: string) => [
  password,
  encodeURIComponent(password),
  new URLSearchParams([["", password]]).toString().slice(1),
  password.replaceAll(/["\\]/gu, "\\$&"),
];

export const RunBrowserStepsImplementation = RunBrowserSteps.implement(
  Effect.gen(function* () {
    const openBrowser = yield* makeOpenBrowser;
    const setting = yield* Config.String("BROWSER_PASSWORD_SITE").pipe(
      Config.withDefault(""),
    );
    const site = URL.parse(setting)?.origin;

    return Effect.fn(function* ({ steps, screenshot = false }, { secrets }) {
      const isSecret = steps.some(
        (step) => "fill" in step && typeof step.with !== "string",
      );
      const password = isSecret
        ? Redacted.value(yield* secrets.BROWSER_PASSWORD)
        : "";
      if (isSecret && (password.length < 8 || !site?.startsWith("http"))) {
        return yield* failed(
          "Set BROWSER_PASSWORD_SITE to the website of the password, such as https://staging.example.com. And BROWSER_PASSWORD needs 8 characters, because Suco cannot hide a shorter one",
        );
      }
      const forms = isSecret ? formsOf(password) : [];
      const hide = (text: string) =>
        forms.reduce((all, form) => all.replaceAll(form, "<redacted>"), text);
      const page = yield* openBrowser(hide);

      /** The steps that worked, and if the next one can have done something. */
      const now = { done: 0, uncertain: false };
      const act = (...args: ReadonlyArray<unknown>) =>
        Effect.gen(function* () {
          now.uncertain = true;
          const problem = yield* page.evaluate(ACT, Schema.String, ...args);
          now.uncertain = problem === "";
          return now.uncertain ? undefined : yield* failed(problem);
        }).pipe(
          // The page can need a moment until it has the element.
          Effect.retry({
            while: () => !now.uncertain,
            times: 40,
            schedule: Schedule.spaced("250 millis"),
          }),
        );
      const run = Effect.fnUntraced(function* (step: typeof Step.Type) {
        if ("open" in step) {
          yield* page.open(step.open, 1280);
        } else if ("click" in step) {
          yield* act(step.click);
        } else if ("fill" in step) {
          yield* typeof step.with === "string"
            ? act(step.fill, step.with)
            : act(step.fill, password, site);
          if (step.enter) {
            if (!(yield* page.evaluate(FOCUS, Schema.Boolean))) {
              return yield* failed(
                "The page took the focus away from the field, so the Enter key was not pressed",
              );
            }
            yield* page.pressEnter;
          }
        } else if (!(yield* page.waitFor(step.wait))) {
          return yield* failed(`"${step.wait}" did not come in 15 seconds`);
        }
        yield* page.settle;
        now.uncertain = false;
        now.done += 1;
      });
      const stopped = yield* Effect.forEach(steps, run, { discard: true }).pipe(
        within(180, "all steps"),
        Effect.as(null),
        Effect.catch(({ reason }) =>
          Effect.succeed({
            step: now.done + 1,
            reason: hide(reason).slice(0, 2000),
            uncertain: now.uncertain,
          }),
        ),
      );
      const { done } = now;
      return yield* Effect.gen(function* () {
        yield* page.settle;
        const end = yield* page.look(0);
        const shows = yield* Effect.forEach(screenshot ? forms : [], (form) =>
          page.evaluate(SHOWS, Schema.Boolean, form),
        );
        const picture =
          screenshot && !shows.includes(true)
            ? { screenshot: yield* page.shoot(1280, false) }
            : {};
        return { done, stopped, ...end, ...page.readLog(), ...picture };
      }).pipe(
        within(60, "the end of the page"),
        Effect.mapError(({ reason }) =>
          StepsUncertain.make({
            done,
            reason: `${stopped ? `${stopped.reason}. ` : ""}${hide(reason)}`,
          }),
        ),
      );
    }, Effect.scoped);
  }),
);
