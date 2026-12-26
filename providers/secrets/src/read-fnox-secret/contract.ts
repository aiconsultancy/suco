import { SecretReader } from "suco";

export class ReadFnoxSecret extends SecretReader("read-fnox-secret", {
  description:
    "Read a secret with `fnox`, which can keep them encrypted with age in a file: `fnox://<name>` from the configuration of the user, or `fnox://<absolute path of a fnox.toml>#<name>`.",
  scheme: "fnox",
}) {}
