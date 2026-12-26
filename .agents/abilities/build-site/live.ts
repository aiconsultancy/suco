import { Effect, FileSystem, Path } from "effect";
import type { AbilityContract } from "suco";
import * as files from "suco/files";
import * as github from "suco/github";
import * as history from "suco/history";
import * as hosts from "suco/hosts";
import * as linear from "suco/linear";
import * as proxmox from "suco/proxmox";
import * as secrets from "suco/secrets";
import * as workshop from "suco/workshop";
import { CheckSite } from "../check-site/contract.ts";
import { BuildSite, SiteNotBuilt } from "./contract.ts";
import { colourOf, doesTag, fieldOf, labelOf } from "./label.ts";

const SOURCE = "site";
const TARGET = "site/dist";

const SHELF: ReadonlyArray<AbilityContract> = [
  hosts,
  files,
  linear,
  github,
  proxmox,
  secrets,
  workshop,
  history,
].flatMap(({ provider }) => provider.abilities.map(({ contract }) => contract));

const OWN: ReadonlyArray<AbilityContract> = [
  BuildSite.contract,
  CheckSite.contract,
];

const each = (
  contracts: ReadonlyArray<AbilityContract>,
  html: (contract: AbilityContract, index: number) => string,
) => contracts.map(html).join("\n");

/** What the tour needs. `<` could end the element that it is in. */
// oxlint-disable-next-line effecttsgo/global-json -- these are plain values of Suco
const data = JSON.stringify({
  shelf: SHELF.map(({ name, description, effect }) => ({
    name,
    description,
    effect,
  })),
  host: fieldOf(hosts.PingHost.contract.input, "host"),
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
    const replaceFile = yield* files.ReplaceFile;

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
      const sources = yield* fs.readDirectory(SOURCE);
      yield* fs.remove(TARGET, { recursive: true, force: true });
      yield* fs.makeDirectory(TARGET);
      yield* Effect.forEach(
        sources.filter((file) => file !== "dist" && file !== "index.html"),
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
        yield* replaceFile({
          path: paths.join(TARGET, "index.html"),
          contents,
        });
        return { folder: TARGET, labels: SHELF.length + OWN.length };
      });
  }),
);
