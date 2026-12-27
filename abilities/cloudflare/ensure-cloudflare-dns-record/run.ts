// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Effect, Equal, Stream } from "effect";
import { HttpClientRequest } from "effect/http";
import { DnsRecord, makeCloudflare, nameOf } from "../_cloudflare/index.ts";
import { CloudflareConflict, EnsureCloudflareDnsRecord } from "./contract.ts";

/** Cloudflare refuses an NS beside each other type, and a CNAME beside an address. */
const isRefused = (types: ReadonlyArray<string>) =>
  types.includes("NS") ||
  (types.includes("CNAME") && (types.includes("A") || types.includes("AAAA")));

const QUOTED = /"((?:\\.|[^"\\])*)"/gu;
/** Cloudflare can write the same value in another way. Capital letters count only in a TXT. */
const valueOf = (type: string, content: string) => {
  if (type === "AAAA") {
    return URL.parse(`http://[${content}]`)?.hostname ?? content;
  }
  if (type !== "TXT") {
    return nameOf(content);
  }
  return content.replaceAll(QUOTED, "").trim() === ""
    ? Array.from(content.matchAll(QUOTED), ([, part = ""]) => part)
        .join("")
        .replaceAll(/\\(\d{3}|.)/gu, (_, code: string) =>
          code.length === 3 ? String.fromCodePoint(Number(code)) : code,
        )
    : content;
};

export const EnsureCloudflareDnsRecordImplementation =
  EnsureCloudflareDnsRecord.implement(
    Effect.map(makeCloudflare, (cloudflare) =>
      Effect.fn(function* (
        { zone, type, name: given, content, replaces, beside, ...options },
        { secrets },
      ) {
        const name = nameOf(given);
        const api = cloudflare(yield* secrets.CLOUDFLARE_API_TOKEN);
        const { path, has } = yield* api.find(zone);
        // Cloudflare can put the zone behind another name, and then nobody has looked at the right one.
        if (!has(name)) {
          return yield* api.failed(
            `${given} is not in ${zone}. Give the whole name, such as www.${zone}`,
          );
        }
        const records = `${path}/dns_records`;
        const there = yield* api
          .list(records, DnsRecord, { "name.exact": name })
          .pipe(
            Stream.filter((one) => nameOf(one.name) === name),
            Stream.runCollect,
          );
        const fits = (one: typeof DnsRecord.Type) =>
          one.type === type &&
          nameOf(one.name) === name &&
          valueOf(type, one.content) === valueOf(type, content) &&
          Equal.equals({ ...one, ...options }, one);

        const old = there.find((one) =>
          replaces === undefined
            ? fits(one)
            : one.id === replaces && one.type === type,
        );
        if (old !== undefined && fits(old)) {
          return { changed: false, record: old, before: null };
        }
        if (old === undefined && replaces !== undefined) {
          return yield* api.failed(
            `${name} has no ${type} record with the id ${replaces}`,
          );
        }
        const existing = there.filter((one) =>
          one.type === type ? !beside : isRefused([one.type, type]),
        );
        if (old === undefined && existing.length > 0) {
          return yield* CloudflareConflict.make({ existing });
        }
        const record = yield* api.change(
          old === undefined
            ? HttpClientRequest.post(records).pipe(
                HttpClientRequest.bodyJsonUnsafe({
                  ttl: 1,
                  type,
                  name,
                  content,
                  ...options,
                }),
              )
            : HttpClientRequest.patch(`${records}/${old.id}`).pipe(
                HttpClientRequest.bodyJsonUnsafe({ content, ...options }),
              ),
          DnsRecord,
        );
        return fits(record) && (old === undefined || record.id === old.id)
          ? { changed: true, record, before: old ?? null }
          : yield* api.uncertain(
              `Cloudflare has made another record of it: ${record.type} ${record.name} ${record.content}, with the id ${record.id}. Look at it before you try again`,
            );
      }),
    ),
  );
