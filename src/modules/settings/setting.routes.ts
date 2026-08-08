import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { requirePermission } from "../../middlewares/auth.js";
import { validate } from "../../middlewares/validate.js";
import { writeAudit } from "../../services/audit.service.js";
import { AppError } from "../../utils/app-error.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { ok } from "../../utils/response.js";

export const settingRouter = Router();
const keySchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{1,119}$/);
const sensitiveKey = /(secret|password|token|database|private|api[_-]?key)/i;

settingRouter.get(
  "/",
  requirePermission("settings.view"),
  asyncHandler(async (_req, res) => {
    const rows = await prisma.setting.findMany({ orderBy: { key: "asc" } });
    return ok(
      res,
      rows.map((row) => (sensitiveKey.test(row.key) ? { ...row, value: "[REDACTED]" } : row)),
    );
  }),
);
settingRouter.put(
  "/:key",
  requirePermission("settings.edit"),
  validate({
    params: z.object({ key: keySchema }),
    body: z.object({ value: z.string().max(10000), description: z.string().max(500).optional().nullable() }),
  }),
  asyncHandler(async (req, res) => {
    if (sensitiveKey.test(req.params.key))
      throw new AppError(
        422,
        "SENSITIVE_SETTING",
        "Los secretos deben administrarse únicamente mediante variables de entorno",
      );
    const previous = await prisma.setting.findUnique({ where: { key: req.params.key } });
    const saved = await prisma.$transaction(async (tx) => {
      const row = await tx.setting.upsert({
        where: { key: req.params.key },
        create: {
          key: req.params.key,
          value: req.body.value,
          description: req.body.description,
          updatedById: req.auth!.userId,
        },
        update: { value: req.body.value, description: req.body.description, updatedById: req.auth!.userId },
      });
      await writeAudit(tx, {
        userId: req.auth!.userId,
        action: "UPDATE",
        module: "SETTINGS",
        entity: "Setting",
        recordId: row.id,
        previousValues: previous,
        newValues: row,
        ipAddress: req.ip,
      });
      return row;
    });
    return ok(res, saved);
  }),
);
