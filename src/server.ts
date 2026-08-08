import { app } from "./app.js";
import { env } from "./config/env.js";
import { prisma } from "./config/prisma.js";
import { startNotificationScheduler } from "./services/notification.service.js";

const server = app.listen(env.PORT, () =>
  console.log(`SIMABI API disponible en http://localhost:${env.PORT}`),
);
startNotificationScheduler();

const shutdown = async (signal: string) => {
  console.log(`${signal}: cerrando SIMABI API`);
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
};

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
