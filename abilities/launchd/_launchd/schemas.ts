import { Schema } from "effect";

/** A field that is not always there. */
export const about = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));

/**
 * The start says that Suco made the service: `launchctl list` shows only the label, and the manual
 * is silent about own keys. The disk of a Mac usually does not tell `Backup` from `backup`.
 */
export const OwnLabel = Schema.String.check(
  Schema.isPattern(/^suco\.[a-z0-9][a-z0-9.-]*$/u, {
    message:
      "Suco changes only services that it made. Their label is `suco.` and then small letters, digits, `.` or `-`",
  }),
).annotate({ description: "The name of the service, such as `suco.backup`" });
