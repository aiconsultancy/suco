import * as files from "suco/files";
import * as history from "suco/history";
import * as hosts from "suco/hosts";
import * as linear from "suco/linear";
import * as proxmox from "suco/proxmox";
import * as secrets from "suco/secrets";
import * as workshop from "suco/workshop";

/** The areas of Suco, by the name that a program imports them by. */
export const AREAS = {
  "suco/hosts": hosts,
  "suco/files": files,
  "suco/linear": linear,
  "suco/proxmox": proxmox,
  "suco/secrets": secrets,
  "suco/workshop": workshop,
  "suco/history": history,
};
