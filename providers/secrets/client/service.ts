import { Effect } from "effect";
import { SecretNotRead } from "suco";
import { makeExecute } from "suco/commands";

const failed = (reason: string) => SecretNotRead.make({ reason });

/**
 * Make a function that starts a program that the user has for their secrets, and gives what it
 * prints. The user has signed in to it, so Suco knows nothing of that.
 */
export const makeReadFrom = Effect.map(
  makeExecute,
  (execute) =>
    (
      program: { readonly command: string; readonly page: string },
      folder?: string,
    ) =>
    (...args: ReadonlyArray<string>) =>
      execute(
        program.command,
        args,
        folder === undefined ? {} : { folder },
      ).pipe(
        Effect.mapError(({ reason }) =>
          failed(
            reason.startsWith("NotFound")
              ? `${program.command} is not installed. See ${program.page}`
              : reason,
          ),
        ),
        Effect.flatMap(({ exitCode, stdout, stderr }) =>
          exitCode === 0
            ? Effect.succeed({ secret: stdout })
            : // Not `stdout`, because that can have a secret.
              failed(
                stderr.trim() ||
                  `${program.command} ended with ${String(exitCode)}`,
              ),
        ),
      ),
);
