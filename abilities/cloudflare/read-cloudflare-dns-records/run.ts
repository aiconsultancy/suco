import { Effect, Stream } from "effect";
import { DnsRecord, makeCloudflare, nameOf } from "../_cloudflare/index.ts";
import { MOST, ReadCloudflareDnsRecords } from "./contract.ts";

export const ReadCloudflareDnsRecordsImplementation =
  ReadCloudflareDnsRecords.implement(
    Effect.map(makeCloudflare, (cloudflare) =>
      Effect.fn(function* ({ zone, name, type }, { secrets }) {
        const api = cloudflare(yield* secrets.CLOUDFLARE_API_TOKEN);
        const { path } = yield* api.find(zone);
        const records = yield* api
          .list(`${path}/dns_records`, DnsRecord, {
            type,
            "name.exact": name && nameOf(name),
          })
          .pipe(Stream.take(MOST + 1), Stream.runCollect);
        return { records: records.slice(0, MOST), more: records.length > MOST };
      }),
    ),
  );
