import { join } from "node:path";

/** Read only Suco settings. Never load configuration from the calling project. */
export const bunFlags = (root: string): ReadonlyArray<string> => [
  "--no-install",
  "--no-env-file",
  `--config=${join(root, "bunfig.toml")}`,
  `--tsconfig-override=${join(root, "tsconfig.json")}`,
];
