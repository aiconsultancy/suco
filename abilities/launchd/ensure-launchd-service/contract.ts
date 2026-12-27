import { Schema } from "effect";
import { Ability } from "suco";
import { LaunchdFailed, LaunchdUncertain } from "../_launchd/errors.ts";
import { about, OwnLabel } from "../_launchd/schemas.ts";

const between = (minimum: number, maximum: number) =>
  Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum, maximum })));

/** The names are those of launchd. */
const Time = Schema.Struct({
  // Without a minute, launchd starts the program in each minute of the hour.
  Minute: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 59 })),
  Hour: between(0, 23),
  Day: between(1, 31),
  Weekday: between(0, 7),
  Month: between(1, 12),
});

export class EnsureLaunchdService extends Ability("ensure-launchd-service", {
  description:
    "Make sure that this Mac has a launchd service of the user that starts a program at set times, at an interval, at the login or always. What the program prints goes to `logFile`. Suco changes only services that Suco made, and loads one with a new definition again. Never put a key in `command`: others can see the arguments of a program.",
  effect: "destroys",
  input: {
    label: OwnLabel,
    command: Schema.NonEmptyArray(Schema.String).annotate({
      description:
        "The full path of the program, and then each argument. There is no shell",
    }),
    at: about(
      Schema.NonEmptyArray(Time),
      "In the time zone of the Mac. A part that is not there means each one. The weekdays 0 and 7 are Sunday. With both `Day` and `Weekday`, one of the two is enough",
    ),
    everySeconds: about(
      Schema.Int.check(Schema.isGreaterThan(0)),
      "The time from one start to the next. Launchd leaves out a start while the program still runs, or while the Mac sleeps",
    ),
    atLogin: about(Schema.Boolean, "Also start it now, and at each login"),
    keepRunning: about(Schema.Boolean, "Start it now, and each time it ends"),
  },
  output: {
    changed: Schema.Boolean,
    file: Schema.String,
    logFile: Schema.String,
  },
  errors: [LaunchdFailed, LaunchdUncertain],
}) {}
