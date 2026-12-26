import * as files from "suco/files";
import * as github from "suco/github";
import * as history from "suco/history";
import * as hosts from "suco/hosts";
import * as linear from "suco/linear";
import * as proxmox from "suco/proxmox";
import * as secrets from "suco/secrets";
import * as workshop from "suco/workshop";

/** The packages in `providers/`. This is the only list of them. */
const packages = [
  files,
  github,
  history,
  hosts,
  linear,
  proxmox,
  secrets,
  workshop,
];

export const providers = packages.map(({ provider }) => provider);

/** What each of them exports, by the name that people import it by. */
export const modulesOfProviders: Readonly<Record<string, object>> =
  Object.fromEntries(
    packages.map((exports) => [`suco/${exports.provider.name}`, exports]),
  );
