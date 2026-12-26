import { Provider } from "suco";
import { ReadProxmoxInventoryLive } from "./src/read-proxmox-inventory/live.ts";

export * from "./src/read-proxmox-inventory/contract.ts";
export { ReadProxmoxInventoryLive };

/** Abilities for a cluster of Proxmox VE, over SSH. */
export const provider = Provider("proxmox", {
  abilities: [ReadProxmoxInventoryLive],
});
