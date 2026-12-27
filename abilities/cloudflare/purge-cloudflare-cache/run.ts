// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import { makeCloudflare, nameOf } from "../_cloudflare/index.ts";
import { PurgeCloudflareCache } from "./contract.ts";

export const PurgeCloudflareCacheImplementation =
  PurgeCloudflareCache.implement(
    Effect.map(makeCloudflare, (cloudflare) =>
      Effect.fn(function* ({ zone, urls }, { secrets }) {
        const api = cloudflare(yield* secrets.CLOUDFLARE_API_TOKEN);
        const { path, has } = yield* api.find(zone);
        const other = urls.find(
          (url) => !has(nameOf(URL.parse(url)?.hostname ?? "")),
        );
        if (other !== undefined) {
          return yield* api.failed(`${other} is not in ${zone}`);
        }
        yield* api.change(
          HttpClientRequest.post(`${path}/purge_cache`).pipe(
            HttpClientRequest.bodyJsonUnsafe({ files: urls }),
          ),
          Schema.Struct({ id: Schema.String }),
        );
        return { requested: urls };
      }),
    ),
  );
