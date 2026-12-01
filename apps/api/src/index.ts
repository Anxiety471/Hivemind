import type { Server } from "node:http";
import { unwrapEnvFromKeyManager } from "@rakazo/adapters";
import { loadRootEnv } from "@rakazo/core/node/load-root-env";
import { stopOnShutdownSignals } from "@rakazo/core/node/shutdown-signals";

loadRootEnv();
await unwrapEnvFromKeyManager();

import { createAdaptorServer } from "@hono/node-server";
import { SERVICE_NAMES } from "@rakazo/logging";
import { createRootLogger } from "@rakazo/logging/axiom";
import { watchEventLoopStalls } from "@rakazo/logging/event-loop";
import { createApp } from "./app.js";
import { loadEnv } from "./env.js";
import { RUN_DRAIN_SIGNAL, trackConnections } from "./http/drain.js";
import { takeInheritedListener } from "./http/inherited-listener.js";

const logger = await createRootLogger(SERVICE_NAMES.api);
const stopStallWatch = watchEventLoopStalls("api.event_loop_stalled");

try {
  const env = loadEnv();
  // A socket unit can own the listening socket, so a restart never refuses a connection: the
  // kernel queues it until the new process takes the socket over. Read it before createApp; the
  // variables are cleared so nothing started later sees them, and the descriptor is close-on-exec
  // once Node listens on it.
  const inherited = takeInheritedListener();
  const { app, stop, handleUpgrade } = await createApp({ ...env, logger });
  // hostname is not a bind address here: it is the default Host for a request that sends none.
  const server = createAdaptorServer({ fetch: app.fetch, hostname: env.apiHost }) as Server;
  const listening = () => {
    const address = server.address();
    const where =
      typeof address === "string"
        ? { "http.socket": address }
        : { "http.host": address?.address ?? env.apiHost, "http.port": address?.port ?? env.port };
    logger.info("api listening", { ...where, "http.socket_activation": inherited !== undefined });
  };
  if (inherited) server.listen({ fd: inherited.fd }, listening);
  else server.listen(env.port, env.apiHost, listening);
  // Desktop apps hold an outbound socket so bots can reach the user's own computer.
  if (handleUpgrade) server.on("upgrade", handleUpgrade);

  // A stop that hands runs back is killed 30 seconds after the signal; leave time for stop().
  const drain = trackConnections(server as Server);
  // Outlive the proxy's 2-minute idle reuse, or a request can hit a socket Node just closed.
  (server as Server).keepAliveTimeout = 125_000;

  let stopped: Promise<void> | undefined;
  const shutdown = (letRunsFinish: boolean) => {
    // Stopping at once claims no new run, even while ordinary requests finish. One without
    // letRunsFinish that arrives while the runs are draining ends the drain at once.
    if (stopped) {
      if (!letRunsFinish) void stop();
      return stopped;
    }
    stopStallWatch();
    stopped = (async () => {
      await stop({ letRunsFinish, connectionsClosed: drain(20_000) });
      await logger.flush({ timeoutMs: 2_000 });
    })();
    return stopped;
  };
  stopOnShutdownSignals(() => shutdown(false));
  // Sent only by a deploy that has already started the next API and waits for this one to exit:
  // stop taking requests at once, but let the chat turns running here end first.
  process.on(RUN_DRAIN_SIGNAL, () => void shutdown(true));
} catch (error) {
  logger.error("api startup failed", error);
  await logger.flush({ timeoutMs: 2_000 });
  process.exit(1);
}
