import app from "./app.js";
import { pool } from "./config/database.js";
import { env } from "./config/env.js";
import { startWebhookWorker } from "./jobs/webhook.worker.js";
import { logServerError } from "./utils/safe-logger.js";

const SHUTDOWN_TIMEOUT_MS = 10_000;

const server = app.listen(env.PORT, () => {
  console.log(`Server running on http://localhost:${env.PORT}`);
});

const webhookWorker = startWebhookWorker();
let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;

  console.log(`Received ${signal}. Shutting down gracefully...`);

  const forceExitTimer = setTimeout(() => {
    console.error(
      `[SERVER_SHUTDOWN] Forced exit after ${SHUTDOWN_TIMEOUT_MS}ms timeout.`,
    );
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExitTimer.unref();

  let exitCode = 0;

  try {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err) {
          reject(err);
          return;
        }
        resolve();
      });
      server.closeIdleConnections?.();
    });

    await webhookWorker.stop();
    await pool.end();
    console.log("Graceful shutdown complete.");
  } catch (error) {
    logServerError("shutdown", error, { signal });
    exitCode = 1;
  } finally {
    clearTimeout(forceExitTimer);
  }

  process.exit(exitCode);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
