import cors from "cors";
import express from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import swaggerUi from "swagger-ui-express";
import { env } from "./config/env.js";
import { prisma } from "./config/prisma.js";
import { openApiDocument } from "./docs/openapi.js";
import { errorHandler, notFound } from "./middlewares/error.js";
import { apiRouter } from "./routes/index.js";
import { requestContextMiddleware } from "./services/request-context.js";

export const createApp = () => {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", env.TRUST_PROXY_HOPS);
  app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
  app.use(
    cors({
      origin: env.FRONTEND_URL.split(",").map((value) => value.trim()),
      credentials: true,
      exposedHeaders: ["X-Unread-Count"],
    }),
  );
  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ extended: false, limit: "2mb" }));
  app.use(requestContextMiddleware);
  app.use(
    "/api/v1/auth/login",
    rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false }),
  );
  app.use(
    ["/api/v1/auth/forgot-password", "/api/v1/auth/reset-password"],
    rateLimit({ windowMs: 60 * 60_000, limit: 10, standardHeaders: "draft-8", legacyHeaders: false }),
  );
  app.use(
    "/api/v1/auth/refresh",
    rateLimit({ windowMs: 15 * 60_000, limit: 120, standardHeaders: "draft-8", legacyHeaders: false }),
  );
  app.get("/health", (_req, res) =>
    res.json({
      success: true,
      data: { service: "simabi-api", status: "ok", version: "1.0.0", time: new Date().toISOString() },
    }),
  );
  app.get("/ready", async (_req, res) => {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ success: true, data: { service: "simabi-api", status: "ready" } });
  });
  app.get("/api/openapi.json", (_req, res) => res.json(openApiDocument));
  app.use("/api/docs", swaggerUi.serve, swaggerUi.setup(openApiDocument));
  app.use("/api/v1", apiRouter);
  app.use(notFound);
  app.use(errorHandler);
  return app;
};

export const app = createApp();
