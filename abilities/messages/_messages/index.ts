import { Schema } from "effect";
import { SecretMissing } from "suco";
import { RequestFailed, RequestUncertain } from "suco/http";

export const MESSAGE_ERRORS = [
  SecretMissing,
  RequestFailed,
  RequestUncertain,
] as const;

const capped =
  (unit: string, sizeOf: (text: string) => number) =>
  (limit: number, what: string) =>
    Schema.NonEmptyString.annotate({
      description: `${what}, at most ${String(limit)} ${unit}`,
    }).check(
      Schema.makeFilter<string>((text) => sizeOf(text) <= limit, {
        message: `${what} has at most ${String(limit)} ${unit}`,
      }),
    );
export const chars = capped("characters", (text) => Array.from(text).length);
export const bytes = capped(
  "bytes",
  (text) => new TextEncoder().encode(text).length,
);
