import { type Effect, Schema } from "effect";

export class BucketFailed extends Schema.TaggedError<BucketFailed>()(
  "BucketFailed",
  {
    reason: Schema.String,
    /** Nobody knows if the service did it. */
    isLost: Schema.Boolean,
  },
) {
  override get message() {
    return this.reason;
  }
}
export const failed = (reason: string, isLost = false) =>
  BucketFailed.make({ reason, isLost });

export interface ObjectStore {
  readonly get: (
    key: string,
  ) => Effect.Effect<
    "missing" | "hidden" | { readonly text: string; readonly etag: string },
    BucketFailed
  >;
  /** Only a definite refusal is a conflict. An unknown outcome fails with BucketFailed. */
  readonly put: (
    key: string,
    body: string,
    expected: string | undefined,
    probe: boolean,
  ) => Effect.Effect<"stored" | "conflict", BucketFailed>;
}

export const conditional = (
  expected: string | undefined,
): Readonly<Record<string, string>> =>
  expected === undefined ? { "if-none-match": "*" } : { "if-match": expected };

export interface ObjectRequest {
  readonly method: "GET" | "PUT";
  readonly key: string;
  /** `if-match` or `if-none-match`. */
  readonly conditions?: Readonly<Record<string, string>>;
  readonly body?: string;
}
