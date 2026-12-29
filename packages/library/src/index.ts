export {
  AbilitiesNotAdded,
  ServiceNotAdded,
  ServiceNotLoaded,
  TrustNotConfirmed,
} from "./errors.ts";
export { OF_SUCO } from "./internal/git.ts";
export type { Provided } from "./internal/modules.ts";
export {
  addAbilities,
  type AddedService,
  addService,
  type CheckTrust,
  type DiscoveredService,
  foldersIn,
  listServices,
  loadAbilities,
  type LoadedService,
  loadService,
  type OfSuco,
  type ProjectAbilities,
  serviceDigest,
  shareAbilities,
  trustAbilities,
  trustedFolders,
} from "./service.ts";
