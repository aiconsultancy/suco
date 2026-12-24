import { Effect } from "effect";
import * as files from "suco/files";
import * as history from "suco/history";
import * as hosts from "suco/hosts";
import * as linear from "suco/linear";
import * as subspace from "suco/subspace";
import * as workshop from "suco/workshop";

/** The packages in `providers/`. This is the only list of them. */
const packages = [files, history, hosts, linear, subspace, workshop];

export const providers = packages.map(({ provider }) => provider);

/** What each of them exports, by the name that people import it by. */
export const exportsOfProviders = Object.fromEntries(
  packages.map((exports) => [
    `suco/${exports.provider.name}`,
    Effect.succeed(exports),
  ]),
);
