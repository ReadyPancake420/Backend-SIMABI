import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { requirePermission } from "../../middlewares/auth.js";
import { validate } from "../../middlewares/validate.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { paginated, pagination } from "../../utils/response.js";

const query = z
  .object({
    page: z.coerce.number().positive().optional(),
    pageSize: z.coerce.number().positive().max(100).optional(),
    userId: z.string().uuid().optional(),
    module: z.string().max(80).optional(),
    action: z.string().max(120).optional(),
    recordId: z.string().max(80).optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
  })
  .refine((value) => !value.from || !value.to || value.from <= value.to, {
    path: ["to"],
    message: "La fecha final debe ser posterior a la inicial",
  });

export const auditRouter = Router();
auditRouter.get(
  "/",
  requirePermission("audit.view"),
  validate({ query }),
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip, take } = pagination(req.query);
    const where = {
      ...(req.query.userId ? { userId: req.query.userId as string } : {}),
      ...(req.query.module ? { module: req.query.module as string } : {}),
      ...(req.query.action ? { action: req.query.action as string } : {}),
      ...(req.query.recordId ? { recordId: req.query.recordId as string } : {}),
      ...(req.query.from || req.query.to
        ? {
            createdAt: {
              ...(req.query.from ? { gte: req.query.from as unknown as Date } : {}),
              ...(req.query.to ? { lte: req.query.to as unknown as Date } : {}),
            },
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        include: { user: { select: { id: true, username: true, firstName: true, lastName: true } } },
        skip,
        take,
        orderBy: { createdAt: "desc" },
      }),
      prisma.auditLog.count({ where }),
    ]);
    return paginated(res, rows, page, pageSize, total);
  }),
);
