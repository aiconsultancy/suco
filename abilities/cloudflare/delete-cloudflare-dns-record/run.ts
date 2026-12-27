// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import { DnsRecord, makeCloudflare } from "../_cloudflare/index.ts";
import { DeleteCloudflareDnsRecord } from "./contract.ts";

export const DeleteCloudflareDnsRecordImplementation =
  DeleteCloudflareDnsRecord.implement(
    Effect.map(makeCloudflare, (cloudflare) =>
      Effect.fn(function* ({ zone, recordId }, { secrets }) {
        const api = cloudflare(yield* secrets.CLOUDFLARE_API_TOKEN);
        const { path } = yield* api.find(zone);
        const record = `${path}/dns_records/${recordId}`;
        const before = yield* api.get(record, DnsRecord);
        const { id } = yield* api.change(
          HttpClientRequest.delete(record),
          Schema.Struct({ id: Schema.String }),
        );
        return id === recordId
          ? { before }
          : yield* api.uncertain(
              `Cloudflare says that it deleted ${id}, and not ${recordId}`,
            );
      }),
    ),
  );
