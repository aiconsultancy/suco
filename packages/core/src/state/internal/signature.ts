import { DateTime, Effect, Option, Redacted } from "effect";
import { Digest, Mac } from "effect/crypto";
import { Hex } from "effect/encoding";

/** Who sends requests to a bucket, and the region that it is in. */
export interface Signer {
  readonly id: string;
  readonly secret: Redacted.Redacted;
  readonly session: Option.Option<Redacted.Redacted>;
  readonly region: string;
}

const ALGORITHM = "AWS4-HMAC-SHA256";
const bytesOf = (text: string) => new TextEncoder().encode(text);
const hashOf = (text: string) =>
  Digest.Digest.use(({ digestHex }) => digestHex(Digest.sha256, bytesOf(text)));
const hmac = (secret: Uint8Array, text: string) =>
  Mac.key(Mac.hmacSha256, secret).pipe(
    Effect.flatMap((key) =>
      Mac.Mac.use(({ sign }) => sign(key, bytesOf(text))),
    ),
    Effect.orDie,
  );

/**
 * The headers of a request without a query, with its signature. This is Signature Version 4 of AWS:
 * https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
 */
export const signedHeaders = Effect.fnUntraced(function* (
  { id, secret, session, region }: Signer,
  request: {
    readonly method: string;
    readonly url: URL;
    /** With names in lower case. */
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string;
  },
) {
  const time = DateTime.formatIso(yield* DateTime.now).replace(
    /[-:]|\.\d+/gu,
    "",
  );
  const hash = yield* hashOf(request.body);
  const headers = {
    ...request.headers,
    "x-amz-content-sha256": hash,
    "x-amz-date": time,
    ...Option.match(session, {
      onNone: () => ({}),
      onSome: (token) => ({ "x-amz-security-token": Redacted.value(token) }),
    }),
  };
  const lines = Object.entries({ ...headers, host: request.url.host })
    .toSorted(([one], [other]) => (one < other ? -1 : 1))
    .map(([name, value]) => [name, `${name}:${value}`] as const);
  const names = lines.map(([name]) => name).join(";");
  const canonical = [
    request.method,
    request.url.pathname,
    "",
    ...lines.map(([, line]) => line),
    "",
    names,
    hash,
  ].join("\n");
  const scope = [time.slice(0, 8), region, "s3", "aws4_request"];
  const place = scope.join("/");
  const text = [ALGORITHM, time, place, yield* hashOf(canonical)].join("\n");
  // Each part is signed with the signature of the part before it.
  const signature = yield* Effect.reduce(
    [...scope, text],
    () => bytesOf(`AWS4${Redacted.value(secret)}`),
    hmac,
  );
  return {
    ...headers,
    authorization: `${ALGORITHM} Credential=${id}/${place},SignedHeaders=${names},Signature=${Hex.encode(signature)}`,
  };
});
