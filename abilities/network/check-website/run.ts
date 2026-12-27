// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { isIP } from "node:net";
import { connect, type TLSSocket } from "node:tls";
import { DateTime, Duration, Effect, Option, Result } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { CheckWebsite } from "./contract.ts";

const MOST = 10;
const MOVED = [301, 302, 303, 307, 308];
/** Suco sends nothing that is private, so it can also ask a site with a wrong certificate. */
const OPTIONS = {
  redirect: "manual",
  tls: { rejectUnauthorized: false },
} as const;

const addressOf = (text: string, from?: string) => {
  const url = URL.parse(text, from);
  if (url === null || !/^https?:$/u.test(url.protocol)) {
    return Effect.fail(`Suco does not ask ${url?.protocol ?? text}`);
  }
  return url.username || url.password
    ? Effect.fail("Suco does not send a user or a password")
    : Effect.succeed(url.href);
};

/** This needs a connection of its own, because `fetch` does not give the certificate. */
const connectTo = ({ hostname, port }: URL) =>
  Effect.callback<TLSSocket, Error>((resume) => {
    const host = hostname.replaceAll(/[[\]]/gu, "");
    const socket = connect(
      {
        host,
        port: Number(port || 443),
        servername: isIP(host) === 0 ? host : "",
        rejectUnauthorized: false,
      },
      () => {
        resume(Effect.succeed(socket));
      },
    );
    socket.once("error", (error) => {
      resume(Effect.fail(error));
    });
    return Effect.sync(() => socket.destroy());
  });

const readCertificate = Effect.fnUntraced(function* (address: string) {
  const url = URL.parse(address);
  if (url?.protocol !== "https:") {
    return null;
  }
  const socket = yield* Effect.acquireRelease(
    connectTo(url),
    (it) => Effect.sync(() => it.destroy()),
    // A server can be silent. The time limit must also end this, and then `connectTo` cleans up.
    { interruptible: true },
  );
  const x509 = socket.getPeerX509Certificate();
  if (x509 === undefined) {
    return null;
  }
  const names = x509.subjectAltName?.matchAll(/(?:DNS|IP Address):([^,]+)/gu);
  const ends = DateTime.makeUnsafe(x509.validTo);
  const left = DateTime.distance(yield* DateTime.now, ends);
  const problem = socket.authorizationError;
  return {
    names: Array.from(names ?? [], ([, name = ""]) => name),
    issuer: x509.issuer.replaceAll("\n", ", "),
    ends: DateTime.formatIso(ends),
    daysLeft: Math.floor(Duration.toDays(left)),
    ...(problem ? { problem: String(problem) } : {}),
  };
}, Effect.scoped);

export const CheckWebsiteImplementation = CheckWebsite.implement(
  Effect.map(HttpClient.HttpClient, (http) => {
    /** Get only the headers. At the end of the scope, the server can stop to send the body. */
    const ask = (address: string) =>
      HttpClient.withScope(http)
        .get(address)
        .pipe(
          Effect.scoped,
          Effect.provideService(FetchHttpClient.RequestInit, OPTIONS),
          Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
          Effect.mapError(({ message, reason: { cause } }) =>
            cause instanceof Error ? cause.message : message,
          ),
        );
    const follow = Effect.fnUntraced(function* (
      url: string,
      redirects: Array<string>,
    ) {
      let address = yield* addressOf(url);
      while (true) {
        const { status, headers } = yield* ask(address);
        const next = headers["location"];
        if (next === undefined || !MOVED.includes(status)) {
          return status;
        }
        if (redirects.length === MOST) {
          return yield* Effect.fail(
            `It has more than ${String(MOST)} redirects`,
          );
        }
        address = yield* addressOf(next, address);
        redirects.push(address);
      }
    });

    return Effect.fn(function* ({ url }) {
      const redirects: Array<string> = [];
      // 30 seconds in all, and a server that does not speak HTTP still has a certificate.
      const [duration, answer] = yield* follow(url, redirects).pipe(
        Effect.timeoutOrElse({
          duration: "20 seconds",
          orElse: () => Effect.fail("No answer in 20 seconds"),
        }),
        Effect.result,
        Effect.timed,
      );
      // A browser also stops at a wrong certificate before a redirect.
      const servers = [url, ...redirects].map((one) => URL.parse(one)?.origin);
      const certificates = yield* Effect.forEach(
        new Set(servers.toReversed()),
        (server = "") =>
          readCertificate(server).pipe(
            Effect.timeout("10 seconds"),
            Effect.orElseSucceed(() => null),
          ),
        { concurrency: "unbounded" },
      );
      const certificate =
        certificates.find((one) => one?.problem !== undefined) ??
        certificates[0] ??
        null;
      const status = answer.pipe(Result.getSuccess, Option.getOrNull);
      const isFine = status !== null && status >= 200 && status < 300;
      return {
        ok: isFine && certificate?.problem === undefined,
        status,
        redirects,
        durationMs: Math.round(Duration.toMillis(duration)),
        certificate,
        ...(Result.isFailure(answer) ? { problem: answer.failure } : {}),
      };
    });
  }),
);
