import app from "./app.js";
import { pool } from "./config/database.js";
import { env } from "./config/env.js";
import { startWebhookWorker } from "./jobs/webhook.worker.js";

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

  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });

  await webhookWorker.stop();
  await pool.end();
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
