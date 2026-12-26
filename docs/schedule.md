# Run at set times

Suco has no scheduler, because your computer has one. This example runs an ability every five
minutes with systemd.

1. Write the service:

   ```ini
   # ~/.config/systemd/user/check-shop.service
   [Service]
   Type=oneshot
   ExecStart=%h/.bun/bin/suco run ping-host --input '{"host":"example.com"}'
   ```

   `ExecStart` needs the full path of `suco`, which `command -v suco` prints. Here `%h` is your
   home folder.

2. Write the timer:

   ```ini
   # ~/.config/systemd/user/check-shop.timer
   [Timer]
   OnCalendar=*:0/5

   [Install]
   WantedBy=timers.target
   ```

3. Start the timer:

   ```sh
   systemctl --user enable --now check-shop.timer
   ```

An ability that fails has the exit code 1, so systemd shows the service as failed.

## What a service does not have

- **The settings of your shell.** Put the [secrets](secrets.md#set-a-secret) in `secrets.env`. If
  the service does not find `bun` or another program, set `Environment=PATH=…` in it.
- **A project.** Suco keeps [state and results](state.md) for each project, and outside of a Git
  repository for each folder. Give services that work together the same `WorkingDirectory`.

For schedules in the cloud, see [Use abilities in Alchemy](alchemy.md).
