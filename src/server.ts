import { app } from "./app";
import { connectDatabase } from "./config/db";
import { env } from "./config/env";

async function startServer(): Promise<void> {
  await connectDatabase();

  app.listen(env.port, () => {
    console.log(
      `KrishiHaat API listening on http://localhost:${env.port} (${env.nodeEnv})`,
    );
  });
}

startServer().catch((error: unknown) => {
  console.error("Failed to start server:", error);
  process.exit(1);
});
