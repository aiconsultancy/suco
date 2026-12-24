import * as BunServices from "@effect/platform-bun/BunServices";
import { ConfigProvider, Layer } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import { RunLog } from "suco/runs";
import { Subspace } from "../../clients/subspace/index.ts";
import { CommentOnSubspaceIssueLive } from "../../src/comment-on-subspace-issue/live.ts";
import { CreateSubspaceIssueLive } from "../../src/create-subspace-issue/live.ts";
import { EnsureSubspaceIssueLive } from "../../src/ensure-subspace-issue/live.ts";
import { FindSubspaceDecisionsLive } from "../../src/find-subspace-decisions/live.ts";
import { FindSubspaceIssuesLive } from "../../src/find-subspace-issues/live.ts";
import { FindSubspaceProjectsLive } from "../../src/find-subspace-projects/live.ts";
import { PostSubspaceProjectUpdateLive } from "../../src/post-subspace-project-update/live.ts";
import { ProposeSubspaceDecisionLive } from "../../src/propose-subspace-decision/live.ts";
import { ReadSubspaceDecisionLive } from "../../src/read-subspace-decision/live.ts";
import { ReadSubspaceIssueLive } from "../../src/read-subspace-issue/live.ts";
import { UpdateSubspaceIssueLive } from "../../src/update-subspace-issue/live.ts";
import { TOKEN } from "./subspace.ts";

/** The Subspace abilities with these settings, and no others. */
export const abilitiesWith = (env: Readonly<Record<string, string>>) =>
  EnsureSubspaceIssueLive.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        FindSubspaceIssuesLive.layer,
        ReadSubspaceIssueLive.layer,
        CreateSubspaceIssueLive.layer,
        UpdateSubspaceIssueLive.layer,
        CommentOnSubspaceIssueLive.layer,
        FindSubspaceProjectsLive.layer,
        PostSubspaceProjectUpdateLive.layer,
        FindSubspaceDecisionsLive.layer,
        ReadSubspaceDecisionLive.layer,
        ProposeSubspaceDecisionLive.layer,
      ),
    ),
    Layer.provide([
      Subspace.layer,
      RunLog.layerNoop,
      SecureRandom.layerWebCrypto,
    ]),
    // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the app uses the same client
    Layer.provide([FetchHttpClient.layer, BunServices.layer]),
    Layer.provide(
      ConfigProvider.layer(
        // Never the Subspace of the person who runs the tests.
        ConfigProvider.fromEnv({ env: { SUBSPACE_HOME: "/nowhere", ...env } }),
      ),
    ),
  );

export const connected = (url: string) =>
  abilitiesWith({ SUBSPACE_API_URL: url, SUBSPACE_TOKEN: TOKEN });
