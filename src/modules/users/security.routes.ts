import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { requirePermission } from "../../middlewares/auth.js";
import { uuidParam, validate } from "../../middlewares/validate.js";
import { writeAudit } from "../../services/audit.service.js";
import { AppError } from "../../utils/app-error.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { created, ok } from "../../utils/response.js";

const roleSchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9_]{2,80}$/),
  name: z.string().trim().min(2).max(120),
  description: z.string().max(500).optional().nullable(),
  active: z.boolean().optional(),
});

export const roleRouter = Router();
roleRouter.param("id", uuidParam);

const validatePermissionGrant = async (permissionIds: string[], granted: string[]) => {
  const permissions = await prisma.permission.findMany({
    where: { id: { in: permissionIds } },
    select: { id: true, code: true },
  });
  if (permissions.length !== new Set(permissionIds).size)
    throw new AppError(422, "INVALID_PERMISSIONS", "Uno o más permisos no existen");
  if (!granted.includes("*") && permissions.some((permission) => !granted.includes(permission.code)))
    throw new AppError(
      403,
      "PRIVILEGE_ESCALATION",
      "No puede otorgar permisos que su propio usuario no posee",
    );
};
roleRouter.get(
  "/",
  requirePermission("users.view"),
  asyncHandler(async (_req, res) =>
    ok(
      res,
      await prisma.role.findMany({
        include: { permissions: { include: { permission: true } }, _count: { select: { users: true } } },
        orderBy: { name: "asc" },
      }),
    ),
  ),
);
roleRouter.post(
  "/",
  requirePermission("roles.manage"),
  validate({ body: roleSchema.extend({ permissionIds: z.array(z.string().uuid()).default([]) }) }),
  asyncHandler(async (req, res) => {
    const { permissionIds, ...data } = req.body;
    await validatePermissionGrant(permissionIds, req.auth!.permissions);
    const saved = await prisma.$transaction(async (tx) => {
      const row = await tx.role.create({
        data: {
          ...data,
          permissions: { create: permissionIds.map((permissionId: string) => ({ permissionId })) },
        },
        include: { permissions: { include: { permission: true } } },
      });
      await writeAudit(tx, {
        userId: req.auth!.userId,
        action: "CREATE",
        module: "SECURITY",
        entity: "Role",
        recordId: row.id,
        newValues: row,
        ipAddress: req.ip,
      });
      return row;
    });
    return created(res, saved);
  }),
);
roleRouter.patch(
  "/:id",
  requirePermission("roles.manage"),
  validate({ body: roleSchema.partial() }),
  asyncHandler(async (req, res) => {
    const previous = await prisma.role.findUnique({ where: { id: req.params.id } });
    if (!previous) throw new AppError(404, "NOT_FOUND", "Rol no encontrado");
    if (previous.code === "SUPERADMIN")
      throw new AppError(409, "PROTECTED_ROLE", "El rol SUPERADMIN no puede modificarse");
    if (previous.isSystem && (req.body.code || req.body.active === false))
      throw new AppError(
        409,
        "PROTECTED_ROLE",
        "No puede cambiar el código ni desactivar un rol del sistema",
      );
    const saved = await prisma.$transaction(async (tx) => {
      const row = await tx.role.update({ where: { id: previous.id }, data: req.body });
      await writeAudit(tx, {
        userId: req.auth!.userId,
        action: "UPDATE",
        module: "SECURITY",
        entity: "Role",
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
roleRouter.put(
  "/:id/permissions",
  requirePermission("roles.manage"),
  validate({ body: z.object({ permissionIds: z.array(z.string().uuid()) }) }),
  asyncHandler(async (req, res) => {
    const role = await prisma.$transaction(async (tx) => {
      const previous = await tx.role.findUnique({
        where: { id: req.params.id },
        include: { permissions: true },
      });
      if (!previous) throw new AppError(404, "NOT_FOUND", "Rol no encontrado");
      if (previous.code === "SUPERADMIN")
        throw new AppError(409, "PROTECTED_ROLE", "Los permisos de SUPERADMIN están protegidos");
      const permissions = await tx.permission.findMany({
        where: { id: { in: req.body.permissionIds } },
        select: { id: true, code: true },
      });
      if (permissions.length !== new Set(req.body.permissionIds).size)
        throw new AppError(422, "INVALID_PERMISSIONS", "Uno o más permisos no existen");
      if (
        !req.auth!.permissions.includes("*") &&
        permissions.some((permission) => !req.auth!.permissions.includes(permission.code))
      )
        throw new AppError(
          403,
          "PRIVILEGE_ESCALATION",
          "No puede otorgar permisos que su propio usuario no posee",
        );
      await tx.rolePermission.deleteMany({ where: { roleId: req.params.id } });
      if (req.body.permissionIds.length)
        await tx.rolePermission.createMany({
          data: req.body.permissionIds.map((permissionId: string) => ({
            roleId: req.params.id,
            permissionId,
          })),
        });
      await tx.session.updateMany({
        where: { user: { userRoles: { some: { roleId: req.params.id } } }, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      const saved = await tx.role.findUnique({
        where: { id: req.params.id },
        include: { permissions: { include: { permission: true } } },
      });
      await writeAudit(tx, {
        userId: req.auth!.userId,
        action: "UPDATE_PERMISSIONS",
        module: "SECURITY",
        entity: "Role",
        recordId: req.params.id,
        previousValues: previous.permissions,
        newValues: req.body.permissionIds,
        ipAddress: req.ip,
      });
      return saved;
    });
    return ok(res, role);
  }),
);

export const permissionRouter = Router();
permissionRouter.get(
  "/",
  requirePermission("roles.manage"),
  asyncHandler(async (_req, res) =>
    ok(res, await prisma.permission.findMany({ orderBy: [{ module: "asc" }, { code: "asc" }] })),
  ),
);
