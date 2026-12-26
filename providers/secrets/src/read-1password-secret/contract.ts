import { SecretReader } from "suco";

export class Read1PasswordSecret extends SecretReader("read-1password-secret", {
  description:
    "Read a secret at `op://<vault>/<item>/<field>` with the `op` command of 1Password.",
  scheme: "op",
}) {}
