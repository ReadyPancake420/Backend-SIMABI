import { Router } from "express";
import { prisma } from "../../config/prisma.js";
import { uuidParam } from "../../middlewares/validate.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { ok, paginated, pagination } from "../../utils/response.js";

export const notificationRouter = Router();
notificationRouter.param("id", uuidParam);
notificationRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip, take } = pagination(req.query);
    const where = { userId: req.auth!.userId, ...(req.query.unread === "true" ? { readAt: null } : {}) };
    const [rows, total, unread] = await Promise.all([
      prisma.notification.findMany({ where, skip, take, orderBy: { createdAt: "desc" } }),
      prisma.notification.count({ where }),
      prisma.notification.count({ where: { userId: req.auth!.userId, readAt: null } }),
    ]);
    res.setHeader("X-Unread-Count", String(unread));
    return paginated(res, rows, page, pageSize, total);
  }),
);
notificationRouter.post(
  "/:id/read",
  asyncHandler(async (req, res) =>
    ok(
      res,
      await prisma.notification.update({
        where: { id: req.params.id, userId: req.auth!.userId },
        data: { readAt: new Date() },
      }),
    ),
  ),
);
notificationRouter.post(
  "/read-all",
  asyncHandler(async (req, res) => {
    const result = await prisma.notification.updateMany({
      where: { userId: req.auth!.userId, readAt: null },
      data: { readAt: new Date() },
    });
    return ok(res, { updated: result.count });
  }),
);
