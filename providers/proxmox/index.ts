import { Provider } from "suco";
import { CreateProxmoxSnapshotLive } from "./src/create-proxmox-snapshot/live.ts";
import { DeleteProxmoxSnapshotLive } from "./src/delete-proxmox-snapshot/live.ts";
import { ReadProxmoxInventoryLive } from "./src/read-proxmox-inventory/live.ts";
import { ReadProxmoxSnapshotsLive } from "./src/read-proxmox-snapshots/live.ts";
import { RestoreProxmoxSnapshotLive } from "./src/restore-proxmox-snapshot/live.ts";
import { StartProxmoxGuestLive } from "./src/start-proxmox-guest/live.ts";
import { StopProxmoxGuestLive } from "./src/stop-proxmox-guest/live.ts";

export {
  GuestNotFound,
  ProxmoxFailed,
  SnapshotNotFound,
} from "./client/index.ts";
export * from "./src/create-proxmox-snapshot/contract.ts";
export * from "./src/delete-proxmox-snapshot/contract.ts";
export * from "./src/read-proxmox-inventory/contract.ts";
export * from "./src/read-proxmox-snapshots/contract.ts";
export * from "./src/restore-proxmox-snapshot/contract.ts";
export * from "./src/start-proxmox-guest/contract.ts";
export * from "./src/stop-proxmox-guest/contract.ts";
export {
  CreateProxmoxSnapshotLive,
  DeleteProxmoxSnapshotLive,
  ReadProxmoxInventoryLive,
  ReadProxmoxSnapshotsLive,
  RestoreProxmoxSnapshotLive,
  StartProxmoxGuestLive,
  StopProxmoxGuestLive,
};

/** Abilities for a cluster of Proxmox VE, over SSH. */
export const provider = Provider("proxmox", {
  abilities: [
    CreateProxmoxSnapshotLive,
    DeleteProxmoxSnapshotLive,
    ReadProxmoxInventoryLive,
    ReadProxmoxSnapshotsLive,
    RestoreProxmoxSnapshotLive,
    StartProxmoxGuestLive,
    StopProxmoxGuestLive,
  ],
});
