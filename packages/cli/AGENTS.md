# Command

The `suco` command and its MCP server. Only this package composes the Layers of the others.
`packages/cli/src/providers.ts` is the one list of providers.

- **Start time.** A plugin compiles Suco to a binary, which `packages/cli/src/binary.ts`
  finds by a hash of the sources. Without one, as in development, each command loads all
  modules that `packages/cli/src/boot.ts` imports, and that is most of its time. Import
  `@effect/platform-bun/BunServices`, not the package. Load what one command needs with
  `import()`, as `packages/cli/src/cli.ts` does for the MCP server.
