import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { requirePermission } from "../../middlewares/auth.js";
import { validate } from "../../middlewares/validate.js";
import { writeAudit } from "../../services/audit.service.js";
import { AppError } from "../../utils/app-error.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { created, ok } from "../../utils/response.js";

const params = z.object({
  group: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9_]{2,80}$/),
});
const body = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9_-]{1,80}$/),
  name: z.string().trim().min(1).max(180),
  description: z.string().max(500).optional().nullable(),
  parentId: z.string().uuid().optional().nullable(),
  sortOrder: z.number().int().min(0).optional(),
  active: z.boolean().optional(),
});

export const referenceCatalogRouter = Router();

const validateParent = async (group: string, parentId?: string | null, currentId?: string) => {
  if (!parentId) return;
  if (parentId === currentId)
    throw new AppError(422, "CATALOG_CYCLE", "Un valor no puede ser su propio superior");
  const parent = await prisma.catalogEntry.findFirst({
    where: { id: parentId, group, active: true, deletedAt: null },
  });
  if (!parent) throw new AppError(422, "INVALID_PARENT", "El valor superior no existe en el mismo catálogo");
  let ancestorId = parent.parentId;
  for (let depth = 0; ancestorId && depth < 50; depth += 1) {
    if (ancestorId === currentId)
      throw new AppError(422, "CATALOG_CYCLE", "La jerarquía del catálogo formaría un ciclo");
    const next: { parentId: string | null } | null = await prisma.catalogEntry.findUnique({
      where: { id: ancestorId },
      select: { parentId: true },
    });
    if (!next) break;
    ancestorId = next.parentId;
  }
};
referenceCatalogRouter.get(
  "/:group",
  requirePermission("catalogs.view"),
  validate({ params }),
  asyncHandler(async (req, res) =>
    ok(
      res,
      await prisma.catalogEntry.findMany({
        where: {
          group: req.params.group,
          ...(req.query.includeInactive === "true" ? {} : { active: true, deletedAt: null }),
        },
        include: { parent: true },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      }),
    ),
  ),
);
referenceCatalogRouter.post(
  "/:group",
  requirePermission("catalogs.manage"),
  validate({ params, body }),
  asyncHandler(async (req, res) => {
    await validateParent(req.params.group, req.body.parentId);
    const saved = await prisma.$transaction(async (tx) => {
      const row = await tx.catalogEntry.create({ data: { ...req.body, group: req.params.group } });
      await writeAudit(tx, {
        userId: req.auth!.userId,
        action: "CREATE",
        module: "CATALOGS",
        entity: "CatalogEntry",
        recordId: row.id,
        newValues: row,
        ipAddress: req.ip,
      });
      return row;
    });
    return created(res, saved);
  }),
);
referenceCatalogRouter.patch(
  "/:group/:id",
  requirePermission("catalogs.manage"),
  validate({ params: params.extend({ id: z.string().uuid() }), body: body.partial() }),
  asyncHandler(async (req, res) => {
    const previous = await prisma.catalogEntry.findFirst({
      where: { id: req.params.id, group: req.params.group, deletedAt: null },
    });
    if (!previous) throw new AppError(404, "NOT_FOUND", "Valor de catálogo no encontrado");
    await validateParent(req.params.group, req.body.parentId, previous.id);
    const saved = await prisma.$transaction(async (tx) => {
      const row = await tx.catalogEntry.update({ where: { id: previous.id }, data: req.body });
      await writeAudit(tx, {
        userId: req.auth!.userId,
        action: "UPDATE",
        module: "CATALOGS",
        entity: "CatalogEntry",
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
referenceCatalogRouter.delete(
  "/:group/:id",
  requirePermission("catalogs.manage"),
  validate({ params: params.extend({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const previous = await prisma.catalogEntry.findFirst({
      where: { id: req.params.id, group: req.params.group, deletedAt: null },
    });
    if (!previous) throw new AppError(404, "NOT_FOUND", "Valor de catálogo no encontrado");
    const activeChildren = await prisma.catalogEntry.count({
      where: { parentId: previous.id, active: true, deletedAt: null },
    });
    if (activeChildren)
      throw new AppError(
        409,
        "CATALOG_HAS_CHILDREN",
        "Desactive o reasigne primero los valores dependientes",
      );
    await prisma.$transaction(async (tx) => {
      await tx.catalogEntry.update({
        where: { id: previous.id },
        data: { active: false, deletedAt: new Date() },
      });
      await writeAudit(tx, {
        userId: req.auth!.userId,
        action: "DEACTIVATE",
        module: "CATALOGS",
        entity: "CatalogEntry",
        recordId: previous.id,
        previousValues: previous,
      });
    });
    return ok(res, { message: "Valor desactivado; las relaciones históricas se conservan" });
  }),
);
