import { Resolver } from "node:dns/promises";
import { domainToASCII } from "node:url";
import { Effect } from "effect";
import { DnsLookupFailed, LookupDns, MOST, TYPES } from "./contract.ts";

/** Node gives a text, the parts of a TXT, or the fields of an MX or a CAA. */
const textOf = (row: object | string) => {
  if (typeof row === "string") {
    return row;
  }
  if (Array.isArray(row)) {
    return row.join("");
  }
  if ("exchange" in row && "priority" in row) {
    // A domain without mail has a dot there.
    return `${String(row.priority)} ${String(row.exchange) || "."}`;
  }
  // Such as { critical: 0, type: "CAA", issue: "letsencrypt.org" }.
  const { critical, type: _, ...value } = { critical: 0, type: "", ...row };
  return [critical, ...Object.entries(value).flat()].join(" ");
};

const messageOf = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);
/** A server said that there is no such name, or that it has no such record. */
const NONE = /^query\w+ (?:ENODATA|ENOTFOUND) /u;

export const LookupDnsImplementation = LookupDns.implement(
  Effect.succeed(
    Effect.fn(function* ({ domain, types = TYPES, server }) {
      const ascii = domainToASCII(domain);
      const resolver = new Resolver({ timeout: 5000, tries: 1 });
      if (ascii === "") {
        return yield* DnsLookupFailed.make({ reason: `${domain} is no name` });
      }
      if (server !== undefined) {
        yield* Effect.try({
          try: () => resolver.setServers([server]),
          catch: (cause) => DnsLookupFailed.make({ reason: messageOf(cause) }),
        });
      }
      const records = yield* Effect.forEach(
        new Set(types),
        (type) =>
          Effect.tryPromise({
            try: () => resolver.resolve(ascii, type),
            catch: messageOf,
          }).pipe(
            Effect.map((rows) =>
              // Only for a SOA, which Suco does not ask for, it is no list.
              [rows]
                .flat()
                .map(textOf)
                // Servers give them in another order each time.
                .toSorted((a, b) =>
                  a.localeCompare(b, "en", { numeric: true }),
                ),
            ),
            Effect.catchIf(
              (message) => NONE.test(message),
              () => Effect.succeed([]),
            ),
            Effect.match({
              onSuccess: (values) => ({
                type,
                values: values.slice(0, MOST),
                more: values.length > MOST,
              }),
              onFailure: (problem) => ({
                type,
                values: null,
                more: false,
                problem,
              }),
            }),
          ),
        { concurrency: 3 },
      );
      return { records };
    }),
  ),
);
