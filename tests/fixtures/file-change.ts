import { watch } from "node:fs";

/** Subscribe before checking: the child can write before the test starts to wait. */
export const fileChange = async (
  folder: string,
  ready: () => boolean,
  exited: Promise<number>,
) => {
  const change = Promise.withResolvers<void>();
  const check = () => {
    try {
      if (ready()) {
        change.resolve();
      }
    } catch (error) {
      change.reject(error);
    }
  };
  const watcher = watch(folder, check);
  try {
    watcher.on("error", change.reject);
    check();
    void exited
      .then((code) => {
        change.reject(
          new Error(`Suco exited with ${code} before the change in ${folder}`),
        );
      })
      .catch(change.reject);
    await change.promise;
  } finally {
    watcher.close();
  }
};
