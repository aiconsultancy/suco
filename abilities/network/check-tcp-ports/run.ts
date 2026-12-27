import { createConnection } from "node:net";
import { Effect } from "effect";
import { CheckTcpPorts, HostNotFound } from "./contract.ts";

const look = (host: string, port: number) =>
  Effect.callback<"open" | "closed" | "noAnswer", HostNotFound>((resume) => {
    const socket = createConnection({ host, port });
    socket.once("connect", () => {
      socket.destroy();
      resume(Effect.succeed("open"));
    });
    socket.once(
      "error",
      ({ code, syscall, message }: NodeJS.ErrnoException) => {
        resume(
          syscall === "getaddrinfo"
            ? HostNotFound.make({ host, reason: message })
            : Effect.succeed(code === "ECONNREFUSED" ? "closed" : "noAnswer"),
        );
      },
    );
    return Effect.sync(() => socket.destroy());
  }).pipe(
    Effect.timeoutOrElse({
      duration: "5 seconds",
      orElse: () => Effect.succeed("noAnswer" as const),
    }),
    Effect.map((state) => ({ port, state })),
  );

export const CheckTcpPortsImplementation = CheckTcpPorts.implement(
  Effect.succeed(
    Effect.fn(function* ({ host, ports }) {
      const all = yield* Effect.forEach(
        new Set(ports),
        (port) => look(host, port),
        { concurrency: 5 },
      );
      const portsThatAre = (wanted: string) =>
        all.filter(({ state }) => state === wanted).map(({ port }) => port);
      return {
        open: portsThatAre("open"),
        closed: portsThatAre("closed"),
        noAnswer: portsThatAre("noAnswer"),
      };
    }),
  ),
);
