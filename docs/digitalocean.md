# DigitalOcean

Suco does not have these abilities built in. Add them first:

```sh
suco add digitalocean
```

Three abilities work with the droplets of a [DigitalOcean](https://www.digitalocean.com) account:

| Ability                       | What it does                                                             |
| ----------------------------- | ------------------------------------------------------------------------ |
| `read-digitalocean-droplets`  | Lists the droplets, with their price for each month                      |
| `ensure-digitalocean-droplet` | Creates a droplet if its name is not there, and waits until it is active |
| `delete-digitalocean-droplet` | Deletes a droplet by its exact name and id                               |

They need the [secret](secrets.md) `DIGITALOCEAN_API_TOKEN`. Make it in the DigitalOcean control
panel, under **API > Tokens**, with read and write access.

```sh
suco run read-digitalocean-droplets --input '{}'
```

The result has each droplet with its state, size, region, addresses, tags and price for each month
in US dollars. It reads all pages, up to 200 droplets. If the list is cut, `more` is true. The list
has no GPU droplets.

```sh
suco run ensure-digitalocean-droplet --input \
  '{"name":"web-1","size":"s-1vcpu-1gb","image":"ubuntu-24-04-x64","region":"nyc3","sshKeys":[289794]}'
```

**A droplet costs money each month.** `ensure-digitalocean-droplet` creates the droplet only if the account has
none with this exact name. If there is one, it changes nothing and gives `changed: false`, and `sizeMatches` is
false if that droplet has another size. In both cases it waits until the droplet is ready, for 300 seconds
unless you set `timeoutSeconds`.

It needs at least one SSH key in `sshKeys`, as an id or a fingerprint. Without one, DigitalOcean
sends a password by email, and an agent cannot log in.

**Do not put secrets in `userData`.** DigitalOcean keeps `userData`, and each program on the server
can read it.

DigitalOcean allows more than one droplet with the same name. If there are some already, the ability changes
nothing and fails with `DigitalOceanNameConflict`. Two calls at the same moment can also make two. So it looks
again after it made one, and fails with the same error and all ids. It never deletes one of them.

```sh
suco run delete-digitalocean-droplet --input '{"name":"web-1","id":123456}'
```

The name and the id must belong to the same droplet. **Everything on the droplet is lost.** The ability waits
until the droplet is gone, for 120 seconds unless you set `timeoutSeconds`.

`RequestFailed` means that DigitalOcean did not do it. After `RequestUncertain`, the droplet can be there or can
be gone, so look with `read-digitalocean-droplets` before you try again. If DigitalOcean accepted the change
already, the reason has the id of the droplet.

To use another address than `https://api.digitalocean.com/v2`, for example an emulator, set
`DIGITALOCEAN_API_URL`. Suco sends your token to that address.
