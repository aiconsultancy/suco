// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { expect, test } from "bun:test";
import { createServer } from "node:http";
import { ConfigProvider, Effect, Layer, Option, Schema } from "effect";
import { Digest, Mac, SecureRandom } from "effect/crypto";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { AbilityStates, BucketAddress, bucketStatesLayer } from "suco/state";

const address = "azure://example/team-state/prefix";
test("only accept Azure account, container and safe path segments", () => {
  const valid = Schema.is(BucketAddress);
  expect(valid(address)).toBe(true);
  expect(valid("azure://abc/abc")).toBe(true);
  for (const name of [
    "ab/abc",
    "abc",
    "abc/ab",
    "abc/a--b",
    "abc/Bad",
    "abc.example/abc",
    "abc:443/abc",
    "foo@abc/abc",
    "abc/abc/../x",
    "abc/abc/%2f",
    "abc/abc?sig=x",
    "abc/abc#x",
    "abc/abc//x",
  ]) {
    expect(valid(`azure://${name}`)).toBe(false);
  }
});

const serve = Effect.fnUntraced(function* (
  fault = "",
  token = "?sv=2019-12-12&sr=c&sp=rw&sig=private%2B%3D",
) {
  const requests: Array<string> = [];
  const stale: Array<string> = [];
  const blobs = new Map<string, { body: string; etag: string }>();
  const server = yield* Effect.acquireRelease(
    Effect.callback<ReturnType<typeof createServer>>((resume) => {
      const listener = createServer((request, response) => {
        let body = "";
        request.setEncoding("utf8");
        request.on("data", (part: string) => {
          body += part;
        });
        request.on("end", () => {
          const url = new URL(request.url ?? "", "http://127.0.0.1");
          const key = decodeURIComponent(url.pathname);
          requests.push(`${request.method} ${key}`);
          const error = (status: number, code: string) =>
            response
              .writeHead(status, { "x-ms-error-code": code })
              .end("private");
          if (url.searchParams.get("sig") !== "private+=") {
            return error(401, "private");
          }
          if (fault === "version") {
            expect(url.searchParams.getAll("api-version")).toEqual([
              "2023-11-03",
            ]);
            expect(request.headers["x-ms-version"]).toBe("2023-11-03");
            expect(url.searchParams.get("sv")).toBe("2019-12-12");
          }
          if (fault === "redirect") {
            return response.writeHead(307, { location: "/elsewhere" }).end();
          }
          if (fault === "denied") {
            return error(403, "private");
          }
          if (fault === "container") {
            return error(404, "ContainerNotFound");
          }
          const previous = blobs.get(key);
          if (request.method === "GET") {
            return previous
              ? response
                  .writeHead(200, { etag: previous.etag })
                  .end(previous.body)
              : error(404, "BlobNotFound");
          }
          if (request.headers["x-ms-blob-type"] !== "BlockBlob") {
            return error(400, "InvalidHeaderValue");
          }
          if (request.headers["if-none-match"] === "*") {
            if (previous) {
              return fault === "version"
                ? error(412, "ConditionNotMet")
                : error(409, "BlobAlreadyExists");
            }
          } else if (request.headers["if-match"] !== previous?.etag) {
            stale.push(key);
            return error(412, "ConditionNotMet");
          }
          blobs.set(key, { body, etag: `"${requests.length}"` });
          if (fault === "drop" && key.endsWith(".json")) {
            return request.socket.destroy();
          }
          return fault === "lost" && key.endsWith(".json")
            ? error(503, "private")
            : response.writeHead(201).end();
        });
      });
      listener.once("error", (error) => resume(Effect.die(error)));
      listener.listen(0, "127.0.0.1", () => resume(Effect.succeed(listener)));
    }),
    (one) =>
      Effect.sync(() => {
        one.close();
      }),
  );
  const binding = server.address();
  if (!binding || typeof binding === "string") {
    return yield* Effect.die("Missing loopback port");
  }
  const client = HttpClient.mapRequest(
    yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer)),
    (request) => {
      const url = new URL(request.url);
      expect(url.origin).toBe("https://example.blob.core.windows.net");
      return HttpClientRequest.setUrl(
        request,
        `http://127.0.0.1:${binding.port}${url.pathname}${url.search}`,
      );
    },
  );
  const open = Effect.fnUntraced(function* (
    destination: string,
    project: string,
    scope: "user" | "project" = "project",
  ) {
    const layer = bucketStatesLayer(destination, Effect.succeed(project)).pipe(
      Layer.provide(
        Layer.mergeAll(
          Digest.layerWebCrypto,
          Mac.layerWebCrypto,
          Layer.succeed(HttpClient.HttpClient, client),
          ConfigProvider.layer(
            ConfigProvider.fromUnknown({ AZURE_STORAGE_SAS_TOKEN: token }),
          ),
        ),
      ),
      Layer.provide(SecureRandom.layerWebCrypto),
    );
    const states = yield* AbilityStates.pipe(Effect.provide(layer));
    return states.slot("count", scope);
  });
  return { slot: yield* open(address, "shop"), open, requests, stale, blobs };
});

const bump = (before: Option.Option<unknown>) =>
  Effect.succeed([
    undefined,
    Option.some(Number(Option.getOrElse(before, () => 0)) + 1),
  ] as const);
test("Azure probes conditions and preserves competing changes", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { slot, requests, stale } = yield* serve();
      yield* slot.modify(bump);
      yield* slot.modify((before) =>
        Option.contains(before, 1)
          ? slot.modify(bump).pipe(Effect.andThen(bump(before)))
          : bump(before),
      );
      expect(stale).toEqual([
        "/team-state/prefix/conditions",
        "/team-state/prefix/projects/shop/count.json",
      ]);
      expect(yield* slot.read).toEqual(Option.some(3));
      expect(requests).toContain(
        "PUT /team-state/prefix/projects/shop/count.json",
      );
      expect(
        requests.filter((one) => one.endsWith("/conditions")),
      ).toHaveLength(3);
    }).pipe(Effect.scoped),
  ));

test.each([
  ["redirect", "307"],
  ["denied", "403"],
  ["container", "ContainerNotFound"],
  ["lost", "503"],
])("Azure fails closed on %s", (fault, reason) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { slot, requests } = yield* serve(fault);
      const error = yield* Effect.flip(slot.modify(bump));
      expect(error.reason).toContain(reason);
      expect(error.reason).not.toContain("private");
      expect(requests).toHaveLength(fault === "lost" ? 5 : 1);
    }).pipe(Effect.scoped),
  ),
);

test("Azure pins the operation version independently of SAS and accepts 412 on create", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { slot } = yield* serve("version");
      yield* slot.modify(bump);
      expect(yield* slot.read).toEqual(Option.some(1));
    }).pipe(Effect.scoped),
  ));

test("Azure project segments cannot alias a longer prefix", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { open, blobs } = yield* serve();
      const left = yield* open(address, "a/projects/b");
      const right = yield* open(`${address}/projects/a`, "b");
      yield* left.modify(bump);
      expect(yield* right.read).toEqual(Option.none());
      expect(
        blobs.has("/team-state/prefix/projects/a%2Fprojects%2Fb/count.json"),
      ).toBe(true);
    }).pipe(Effect.scoped),
  ));

test.each([true, false])(
  "Azure isolates project user from nested user scope, project first: %s",
  (projectFirst) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { open } = yield* serve();
        const project = yield* open(address, "user");
        const user = yield* open(`${address}/projects`, "other", "user");
        const first = projectFirst ? project : user;
        const second = projectFirst ? user : project;
        yield* first.modify(bump);
        expect(yield* second.read).toEqual(Option.none());
        yield* second.modify(bump);
        yield* second.modify(bump);
        expect(yield* first.read).toEqual(Option.some(1));
      }).pipe(Effect.scoped),
    ),
);

test("Azure never replays a committed PUT after the socket closes", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { slot, requests, blobs } = yield* serve("drop");
      const error = yield* Effect.flip(slot.modify(bump));
      expect(error.reason).toContain("no answer");
      expect(error.reason).not.toContain("private");
      expect(
        blobs.get("/team-state/prefix/projects/shop/count.json")?.body,
      ).toContain('"state":1');
      expect(requests).toHaveLength(5);
      expect(yield* slot.read).toEqual(Option.some(1));
      expect(
        requests.filter(
          (one) => one.startsWith("PUT ") && one.endsWith(".json"),
        ),
      ).toHaveLength(1);
    }).pipe(Effect.scoped),
  ));

test.each([
  "https://example/?sig=private",
  "sv=2023-11-03&sr=c&sig=private&api-version=2012-02-12",
  "sv=2023-11-03&sr=c&sig=private&%61pi-version=2012-02-12",
])("reject malformed SAS before making a request (%#)", (token) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { slot, requests } = yield* serve("", token);
      expect((yield* Effect.flip(slot.read)).reason).not.toContain("private");
      expect(requests).toEqual([]);
    }).pipe(Effect.scoped),
  ),
);
