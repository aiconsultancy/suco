# Tailscale

Suco does not have these abilities built in. Add them first:

```sh
suco add tailscale
```

These abilities read the Tailscale network of this computer. They run `tailscale` on this computer and
need no key. They change nothing.

They need [Tailscale](https://tailscale.com/download) to be installed, running and signed in. If it is
not there, or if it is stopped, the error says what to do.

| Ability                      | What it does                                                           |
| ---------------------------- | ---------------------------------------------------------------------- |
| `read-tailscale-devices`     | Lists the devices, their addresses, state and key expiry               |
| `check-tailscale-connection` | Pings one device and says if it answers directly or through a relay    |
| `read-tailscale-settings`    | Shows the exit node, approved routes, DNS settings and Health warnings |

## List the devices

```sh
suco run read-tailscale-devices --input '{}'
```

```json
{
  "devices": [
    {
      "name": "web",
      "dnsName": "web.tail.example.ts.net",
      "addresses": ["100.64.0.2"],
      "system": "linux",
      "online": true,
      "lastSeen": null,
      "keyExpiresAt": "2027-01-10T00:00:00Z",
      "keyExpired": false,
      "keyExpiringSoon": false,
      "thisComputer": false
    }
  ],
  "found": 1,
  "more": false
}
```

`lastSeen` is when the control server last saw a device. It is null if there is no record, also for
some devices that are online. `keyExpiringSoon` is true if the node key has expired or ends within
`expiringWithinDays`, which defaults to 14. `limit` defaults to 100. If there are more devices, the
result says `"more": true` and `found` gives the full number.

## Check a connection

```sh
suco run check-tailscale-connection --input '{"host":"web"}'
```

```json
{
  "reachable": true,
  "direct": false,
  "relay": "DERP(nyc)",
  "latencyMs": 42,
  "replies": 3,
  "reason": null
}
```

`host` is a name or a Tailscale address from `read-tailscale-devices`. The ability sends at most
`pings` pings, which defaults to 3, and waits at most `timeoutSeconds` for each, which defaults to 5.
A device that does not answer gives `"reachable": false` and is not an error. A name that no device
has is an error.

`direct` is true when the last answer came without a relay. `latencyMs` is the round-trip time of
the last answer. `reason` is null when the device answered. If it did not answer, `reason` has the
text of `tailscale`, such as `no reply` or `peer's node key has expired`.

## Read the settings

```sh
suco run read-tailscale-settings --input '{}'
```

```json
{
  "exitNode": { "name": "exit", "online": true },
  "routes": ["192.0.2.0/24"],
  "dns": {
    "magicDnsEnabled": true,
    "magicDnsSuffix": "tail.example.ts.net",
    "tailscaleDns": true,
    "searchDomains": ["tail.example.ts.net"],
    "splitDns": {},
    "systemError": null
  },
  "warnings": []
}
```

`routes` has only the subnet routes that an admin has approved for this computer. `warnings` has
the text of each item in `Health`. It is empty if Tailscale reports no problem. `exitNode` is null
if this computer does not use an exit node.

## What to be careful about

- These abilities only read. They do not change the network, routes, DNS or devices.
- The output has the names and addresses of your devices. Keep it out of files that other people
  can read.
- `read-tailscale-settings` also runs `tailscale dns status --json`. Update Tailscale if that
  command is not there.
