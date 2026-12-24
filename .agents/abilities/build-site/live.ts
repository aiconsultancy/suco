import { Effect, FileSystem, Path } from "effect";
import type { AbilityContract } from "suco";
import { CheckHosts } from "suco/abilities/check-hosts";
import { CommentOnSubspaceIssue } from "suco/abilities/comment-on-subspace-issue";
import { CreateAbility } from "suco/abilities/create-ability";
import { CreateLinearIssue } from "suco/abilities/create-linear-issue";
import { CreateSubspaceIssue } from "suco/abilities/create-subspace-issue";
import { EnsureLinearIssue } from "suco/abilities/ensure-linear-issue";
import { EnsureSubspaceIssue } from "suco/abilities/ensure-subspace-issue";
import { FindLinearIssues } from "suco/abilities/find-linear-issues";
import { FindRepeatedWork } from "suco/abilities/find-repeated-work";
import { FindSharedAbilities } from "suco/abilities/find-shared-abilities";
import { FindSubspaceDecisions } from "suco/abilities/find-subspace-decisions";
import { FindSubspaceIssues } from "suco/abilities/find-subspace-issues";
import { FindSubspaceProjects } from "suco/abilities/find-subspace-projects";
import { InspectRuns } from "suco/abilities/inspect-runs";
import { PingHost } from "suco/abilities/ping-host";
import { PostSubspaceProjectUpdate } from "suco/abilities/post-subspace-project-update";
import { ProposeSubspaceDecision } from "suco/abilities/propose-subspace-decision";
import { ReadResults } from "suco/abilities/read-results";
import { ReadSubspaceDecision } from "suco/abilities/read-subspace-decision";
import { ReadSubspaceIssue } from "suco/abilities/read-subspace-issue";
import { UpdateSubspaceIssue } from "suco/abilities/update-subspace-issue";
import { ValidateConfig } from "suco/abilities/validate-config";
import { WatchHosts } from "suco/abilities/watch-hosts";
import { WriteFile } from "suco/abilities/write-file";
import { CheckSite } from "../check-site/contract.ts";
import { BuildSite, SiteNotBuilt } from "./contract.ts";
import { colourOf, doesTag, fieldOf, labelOf } from "./label.ts";

const SOURCE = "site";
const TARGET = "site/dist";

const SHELF: ReadonlyArray<AbilityContract> = [
  CheckHosts,
  PingHost,
  WatchHosts,
  ValidateConfig,
  WriteFile,
  EnsureLinearIssue,
  FindLinearIssues,
  CreateLinearIssue,
  EnsureSubspaceIssue,
  FindSubspaceIssues,
  ReadSubspaceIssue,
  CreateSubspaceIssue,
  UpdateSubspaceIssue,
  CommentOnSubspaceIssue,
  FindSubspaceProjects,
  PostSubspaceProjectUpdate,
  FindSubspaceDecisions,
  ReadSubspaceDecision,
  ProposeSubspaceDecision,
  CreateAbility,
  InspectRuns,
  ReadResults,
  FindSharedAbilities,
  FindRepeatedWork,
].map(({ contract }) => contract);

const OWN: ReadonlyArray<AbilityContract> = [
  BuildSite.contract,
  CheckSite.contract,
];

const each = (
  contracts: ReadonlyArray<AbilityContract>,
  html: (contract: AbilityContract, index: number) => string,
) => contracts.map(html).join("\n");

/** What the tour needs. `<` could end the element that it is in. */
const data = JSON.stringify({
  shelf: SHELF.map(({ name, description, effect }) => ({
    name,
    description,
    effect,
  })),
  host: fieldOf(PingHost.contract.input, "host"),
}).replaceAll("<", String.raw`\u003c`);

/** The eight parts of the orange in the logo. */
const segments = Array.from(
  { length: 8 },
  (_, index) =>
    `<path d="M50 48 L46.2 38 A12.6 12.6 0 0 1 53.8 38 Z" transform="rotate(${index * 45 + 12} 50 50)"/>`,
).join("");

/** What replaces each `{{name}}` in `index.html`. */
const parts: Readonly<Record<string, string>> = {
  count: String(SHELF.length + OWN.length),
  shelf: each(
    SHELF,
    (contract) =>
      `<li><a class="${colourOf(contract)}" href="#${contract.name}">${contract.name}${doesTag(contract)}</a></li>`,
  ),
  labels: each(SHELF, labelOf),
  own: each(OWN, labelOf),
  segments,
  data,
};

export const BuildSiteLive = BuildSite.live(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const writeFile = yield* WriteFile;

    const build = Effect.gen(function* () {
      const template = yield* fs.readFileString(
        paths.join(SOURCE, "index.html"),
      );
      const holes = Object.keys(parts).map((name) => `{{${name}}}`);
      const without = holes.filter((hole) => !template.includes(hole));
      if (without.length > 0) {
        // This is not the website of Suco, so leave `site/dist` as it is.
        return yield* SiteNotBuilt.make({
          path: paths.join(SOURCE, "index.html"),
          reason: `It does not have ${without.join(", ")}`,
        });
      }
      const files = yield* fs.readDirectory(SOURCE);
      yield* fs.remove(TARGET, { recursive: true, force: true });
      yield* fs.makeDirectory(TARGET);
      yield* Effect.forEach(
        files.filter((file) => file !== "dist" && file !== "index.html"),
        (file) => fs.copy(paths.join(SOURCE, file), paths.join(TARGET, file)),
      );
      return template.replaceAll(
        /\{\{(\w+)\}\}/gu,
        (hole, name: string) => parts[name] ?? hole,
      );
    }).pipe(
      Effect.catchTag("PlatformError", (cause) =>
        SiteNotBuilt.make({ path: SOURCE, reason: cause.message }),
      ),
    );

    return () =>
      Effect.gen(function* () {
        const contents = yield* build;
        yield* writeFile({
          path: paths.join(TARGET, "index.html"),
          contents,
          overwrite: true,
        }).pipe(Effect.catchTag("FileExists", Effect.die));
        return { folder: TARGET, labels: SHELF.length + OWN.length };
      });
  }),
);
