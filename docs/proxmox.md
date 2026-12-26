# Proxmox

Suco does not have these abilities built in. Add them first:

```sh
suco add proxmox
```

These abilities work with a Proxmox VE cluster. They connect to one node with
[SSH](ssh.md#how-it-connects) and call `pvesh` there, so they need no API token. That node passes a
request on to the other nodes.

## List what is there

```sh
suco run read-proxmox-inventory --input '{"address":"pve1","user":"root"}'
```

This lists the nodes, virtual machines, containers and storages, with their state, size and load. It
changes nothing.

- If the user is not root, set `sudo`. The `sudo` on the node must need no password.
- `"addresses": true` also asks each running guest for its IP addresses. A virtual machine needs the
  QEMU guest agent for that.

## Change one guest

A guest is a virtual machine or a container. `guest` is its number or its exact name. If no guest has
that name, or more than one, the ability changes nothing.

| Ability                    | What it does                                                         |
| -------------------------- | -------------------------------------------------------------------- |
| `start-proxmox-guest`      | Starts the guest                                                     |
| `stop-proxmox-guest`       | Shuts the guest down. With `force`, turns it off if it does not stop |
| `read-proxmox-snapshots`   | Lists its snapshots                                                  |
| `create-proxmox-snapshot`  | Makes a snapshot, for example before an upgrade                      |
| `restore-proxmox-snapshot` | Goes back to a snapshot. **All that changed since then is lost**     |
| `delete-proxmox-snapshot`  | Deletes a snapshot                                                   |

```sh
suco run create-proxmox-snapshot --input \
  '{"address":"pve1","user":"root","guest":"homebridge","snapshot":"before-upgrade"}'
```

Each ability waits until Proxmox is done, and then asks Proxmox if the task succeeded. If the connection
breaks while Proxmox works, the error says that Proxmox can still be at work. Look at the guest before
you try again.

A snapshot is on the same disk as the guest, so it is not a backup.
