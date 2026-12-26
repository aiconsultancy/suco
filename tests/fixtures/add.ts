import { fileURLToPath } from "node:url";

const MAIN = fileURLToPath(
  new URL("../../packages/cli/src/main.ts", import.meta.url),
);

/** Add abilities of Suco by their name, for the user whose home folder is `home`. */
export const addFor = (home: string, name: string) => {
  const { stderr, exitCode } = Bun.spawnSync(
    [process.execPath, MAIN, "add", name],
    { cwd: home, env: { PATH: process.env["PATH"], HOME: home } },
  );
  if (exitCode !== 0) {
    throw new Error(String(stderr));
  }
};
