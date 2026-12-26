import { SecretReader } from "suco";

export class ReadValsSecret extends SecretReader("read-vals-secret", {
  description:
    "Read a secret at an address such as `ref+awssecrets://<name>#/<key>` with `vals`, which knows AWS, Azure, Google Cloud, HashiCorp Vault, SOPS and more.",
  scheme: "ref",
}) {}
