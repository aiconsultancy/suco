# Hetzner Cloud

Suco does not have these abilities built in. Add them first:

```sh
suco add hetzner
```

Three abilities work with the servers of a [Hetzner Cloud](https://www.hetzner.com/cloud)
project:

| Ability                 | What it does                                                           |
| ----------------------- | ---------------------------------------------------------------------- |
| `read-hetzner-servers`  | Lists the servers, with their net and gross price for each month       |
| `ensure-hetzner-server` | Creates a server if its name is not there, and waits until it is ready |
| `delete-hetzner-server` | Deletes a server by its exact name and id                              |

They need the [secret](secrets.md) `HETZNER_API_TOKEN`. Make it in the Hetzner Console of the
project, under **Security > API tokens**. A token works only in its own project.

```sh
suco run read-hetzner-servers --input '{}'
```

The result has each server with its state, type, location, addresses, labels and monthly net and
gross price for its location. The price is in the currency of the project. It reads all pages, up
to 200 servers. If the list is cut, `more` is true.

```sh
suco run ensure-hetzner-server --input \
  '{"name":"web-1","serverType":"cpx22","image":"ubuntu-24.04","location":"nbg1","sshKeys":["ops"]}'
```

**A server costs money each month.** `ensure-hetzner-server` creates the server only if the project has none
with this exact name. If there is one, it changes nothing and gives `changed: false`, and `typeMatches` is
false if that server has another type. In both cases it waits until the server is ready, for 300 seconds
unless you set `timeoutSeconds`. It needs at least one SSH key of the project, by its name, and does not give
a root password.

**Do not put secrets in `userData`.** Hetzner keeps `userData`, and each program on the server can
read it.

```sh
suco run delete-hetzner-server --input '{"name":"web-1","id":123456}'
```

The name and the id must belong to the same server. **Everything on the server is lost.** The ability waits
until the server is gone, for 120 seconds unless you set `timeoutSeconds`. A server with delete protection
stays, and the error has the words of Hetzner. Remove the protection in the Hetzner Console first.

`RequestFailed` means that Hetzner did not do it, for example with status 409 if another call made the server
at the same moment. Then call `ensure-hetzner-server` again. After `RequestUncertain`, the server can be there
or can be gone, so look with `read-hetzner-servers` before you try again. If Hetzner accepted the change
already, the reason has the id of the server.

To use another address than `https://api.hetzner.cloud/v1`, for example an emulator, set
`HETZNER_API_URL`. Suco sends your token to that address.
