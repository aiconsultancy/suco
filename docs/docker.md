# Docker

Add the Docker first-party abilities:

```sh
suco add docker
```

Each host needs Docker Engine and the Docker CLI. For an update, it also needs Docker Compose 2.21
or later. Podman is not supported. Run on this computer by leaving out `hosts`. For SSH,
give each host a `name` for the result and its `address` or SSH alias. If only root can use Docker, set
`"sudo":true`. This uses `sudo -n sh`, which must not ask for a password.

## Check containers and disk use

```sh
suco run read-docker-inventory --input '{"hosts":[{"name":"workshop","address":"workshop"},{"name":"shed","address":"shed"}]}'
```

This lists at most 100 containers per host, including stopped containers. `more` means more
containers exist. A null `project` means the container has no Compose project. A null `health` means
Docker has no health status for it. The disk summary covers the whole Docker Engine.

## Read recent logs

```sh
suco run read-docker-logs --input '{"container":"web","lines":20}'
```

Give the exact container name. The result includes both output streams, with at most 100 lines and
8000 characters from each host. `truncated` means the result leaves out older output.

Suco hides the passwords, tokens and keys that it finds in the logs. [It cannot find all](write.md#hide-what-is-private-in-a-text),
so do not share the logs. These abilities do not read container environment variables.

## Restart a container

```sh
suco run restart-docker-container --input '{"container":"web","observeSeconds":10}'
```

The restart interrupts the container. `stayedUp` checks that the new process still runs after the
specified time. Check `health` separately to see whether the application is ready.

## Update a Compose project

```sh
suco run update-docker-compose --input '{"project":"shop","waitSeconds":90}'
```

The project must already have containers. Compose writes in their labels which files and folder they come
from, and the ability uses those. It changes nothing if the containers come from different files. It updates only
the services that have a container, so a service of a profile that is off stays off. It does not build images or
remove orphans, and it can interrupt services.

`ready` is true if each service runs, is healthy if it has a health check, or has ended with code zero. If a pull or
the start fails, `problem` has what Compose said. After a failed pull, some image tags may already point to new
images, but no container has changed. `images` has the image ID of each service before and after. No rollback runs
automatically. If an old image is still on the host, tag it and point a Compose override at that tag. This does not
undo changes to data or to your Compose file.

The `failed` list shows hosts that could not complete the request. With `not reached`, the script
did not start. With `connection lost` or `time is up`, it can still run on the host. Check the host
first. Do not retry a change at once.
