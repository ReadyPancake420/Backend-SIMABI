import bcrypt from "bcrypt";
import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { requireAllPermissions, requirePermission } from "../../middlewares/auth.js";
import { uuidParam, validate } from "../../middlewares/validate.js";
import { writeAudit } from "../../services/audit.service.js";
import { AppError } from "../../utils/app-error.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { created, ok, paginated, pagination } from "../../utils/response.js";

const userSchema = z.object({
  firstName: z.string().trim().min(2).max(100),
  lastName: z.string().trim().min(2).max(100),
  username: z
    .string()
    .trim()
    .toLowerCase()
    .min(3)
    .max(80)
    .regex(/^[a-z0-9._-]+$/),
  email: z.string().trim().toLowerCase().email().max(180),
  password: z
    .string()
    .min(12)
    .regex(/[A-Z]/)
    .regex(/[a-z]/)
    .regex(/\d/)
    .regex(/[^A-Za-z0-9]/),
  departmentId: z.string().uuid().optional().nullable(),
  employeeId: z.string().uuid().optional().nullable(),
  roleIds: z.array(z.string().uuid()).min(1),
});

const updateSchema = userSchema
  .omit({ password: true })
  .partial()
  .extend({
    status: z.enum(["ACTIVE", "INACTIVE", "BLOCKED"]).optional(),
    roleIds: z.array(z.string().uuid()).min(1).optional(),
  });
const querySchema = z.object({
  page: z.coerce.number().positive().optional(),
  pageSize: z.coerce.number().positive().max(100).optional(),
  search: z.string().max(100).optional(),
  status: z.enum(["ACTIVE", "INACTIVE", "BLOCKED"]).optional(),
  roleId: z.string().uuid().optional(),
  departmentId: z.string().uuid().optional(),
  sortBy: z.enum(["lastName", "username", "email", "status", "lastAccessAt", "createdAt"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
});

const safeSelect = {
  id: true,
  firstName: true,
  lastName: true,
  username: true,
  email: true,
  status: true,
  mustChangePassword: true,
  departmentId: true,
  employeeId: true,
  lastAccessAt: true,
  createdAt: true,
  updatedAt: true,
  department: { select: { id: true, code: true, name: true } },
  userRoles: { include: { role: true } },
} as const;

const protectedRoleCodes = new Set(["SUPERADMIN", "ADMIN_MUNICIPAL"]);

const validateUserRelations = async (
  departmentId: string | null | undefined,
  employeeId: string | null | undefined,
  currentUserId?: string,
) => {
  const [department, employee, duplicateEmployee] = await Promise.all([
    departmentId
      ? prisma.department.findFirst({ where: { id: departmentId, active: true, deletedAt: null } })
      : null,
    employeeId
      ? prisma.employee.findFirst({ where: { id: employeeId, active: true, deletedAt: null } })
      : null,
    employeeId
      ? prisma.user.findFirst({
          where: { employeeId, ...(currentUserId ? { id: { not: currentUserId } } : {}) },
          select: { id: true },
        })
      : null,
  ]);
  if (departmentId && !department)
    throw new AppError(422, "INVALID_DEPARTMENT", "La dependencia no existe o está inactiva");
  if (employeeId && !employee)
    throw new AppError(422, "INVALID_EMPLOYEE", "El empleado no existe o está inactivo");
  if (duplicateEmployee)
    throw new AppError(409, "EMPLOYEE_ALREADY_LINKED", "El empleado ya está vinculado a otro usuario");
  if (employee && departmentId && employee.departmentId !== departmentId)
    throw new AppError(
      422,
      "EMPLOYEE_DEPARTMENT_MISMATCH",
      "El empleado no pertenece a la dependencia seleccionada",
    );
  return departmentId ?? employee?.departmentId ?? null;
};

export const usersRouter = Router();
usersRouter.param("id", uuidParam);

usersRouter.get(
  "/",
  requirePermission("users.view"),
  validate({ query: querySchema }),
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip, take } = pagination(req.query);
    const search = req.query.search as string | undefined;
    const where = {
      deletedAt: null,
      ...(req.query.status ? { status: req.query.status as "ACTIVE" } : {}),
      ...(req.query.departmentId ? { departmentId: req.query.departmentId as string } : {}),
      ...(req.query.roleId ? { userRoles: { some: { roleId: req.query.roleId as string } } } : {}),
      ...(search
        ? {
            OR: [
              { username: { contains: search, mode: "insensitive" as const } },
              { email: { contains: search, mode: "insensitive" as const } },
              { firstName: { contains: search, mode: "insensitive" as const } },
              { lastName: { contains: search, mode: "insensitive" as const } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      prisma.user.findMany({
        where,
        select: safeSelect,
        skip,
        take,
        orderBy: req.query.sortBy
          ? { [req.query.sortBy as string]: req.query.sortOrder === "desc" ? "desc" : "asc" }
          : [{ status: "asc" }, { lastName: "asc" }],
      }),
      prisma.user.count({ where }),
    ]);
    return paginated(res, rows, page, pageSize, total);
  }),
);

usersRouter.post(
  "/",
  requireAllPermissions("users.create", "roles.manage"),
  validate({ body: userSchema }),
  asyncHandler(async (req, res) => {
    const { password, roleIds, ...data } = req.body;
    const roles = await prisma.role.findMany({ where: { id: { in: roleIds }, active: true } });
    if (roles.length !== new Set(roleIds).size)
      throw new AppError(422, "INVALID_ROLES", "Uno o más roles no existen o están inactivos");
    if (roles.some((role) => protectedRoleCodes.has(role.code)) && !req.auth!.roles.includes("SUPERADMIN"))
      throw new AppError(
        403,
        "PRIVILEGE_ESCALATION",
        "Solo un superadministrador puede asignar un rol administrativo",
      );
    data.departmentId = await validateUserRelations(data.departmentId, data.employeeId);
    const passwordHash = await bcrypt.hash(password, env.BCRYPT_ROUNDS);
    const user = await prisma.$transaction(async (tx) => {
      const saved = await tx.user.create({
        data: {
          ...data,
          passwordHash,
          createdById: req.auth!.userId,
          userRoles: { create: roleIds.map((roleId: string) => ({ roleId, assignedBy: req.auth!.userId })) },
        },
        select: safeSelect,
      });
      await writeAudit(tx, {
        userId: req.auth!.userId,
        action: "CREATE",
        module: "USERS",
        entity: "User",
        recordId: saved.id,
        newValues: saved,
        ipAddress: req.ip,
      });
      return saved;
    });
    return created(res, user);
  }),
);

usersRouter.get(
  "/:id",
  requirePermission("users.view"),
  asyncHandler(async (req, res) => {
    const user = await prisma.user.findFirst({
      where: { id: req.params.id, deletedAt: null },
      select: safeSelect,
    });
    if (!user) throw new AppError(404, "NOT_FOUND", "Usuario no encontrado");
    return ok(res, user);
  }),
);

usersRouter.patch(
  "/:id",
  requirePermission("users.edit"),
  validate({ body: updateSchema }),
  asyncHandler(async (req, res) => {
    const previous = await prisma.user.findFirst({
      where: { id: req.params.id, deletedAt: null },
      select: safeSelect,
    });
    if (!previous) throw new AppError(404, "NOT_FOUND", "Usuario no encontrado");
    if (
      previous.userRoles.some((assignment) => protectedRoleCodes.has(assignment.role.code)) &&
      !req.auth!.roles.includes("SUPERADMIN")
    )
      throw new AppError(
        403,
        "PROTECTED_ADMINISTRATOR",
        "Solo un superadministrador puede modificar otro administrador",
      );
    const { roleIds, ...data } = req.body;
    if (roleIds && !req.auth!.permissions.includes("*") && !req.auth!.permissions.includes("roles.manage"))
      throw new AppError(403, "FORBIDDEN", "No tiene permiso para modificar roles");
    if (roleIds) {
      const roles = await prisma.role.findMany({ where: { id: { in: roleIds }, active: true } });
      if (roles.length !== new Set(roleIds).size)
        throw new AppError(422, "INVALID_ROLES", "Uno o más roles no existen o están inactivos");
      const wasSuperadmin = previous.userRoles.some((assignment) => assignment.role.code === "SUPERADMIN");
      const wasAdministrator = previous.userRoles.some((assignment) =>
        protectedRoleCodes.has(assignment.role.code),
      );
      if (
        (wasAdministrator || roles.some((role) => protectedRoleCodes.has(role.code))) &&
        !req.auth!.roles.includes("SUPERADMIN")
      )
        throw new AppError(
          403,
          "PRIVILEGE_ESCALATION",
          "Solo un superadministrador puede modificar roles administrativos",
        );
      const remainsSuperadmin = roles.some((role) => role.code === "SUPERADMIN");
      if (wasSuperadmin && !remainsSuperadmin) {
        const activeSuperadmins = await prisma.user.count({
          where: {
            status: "ACTIVE",
            deletedAt: null,
            userRoles: { some: { role: { code: "SUPERADMIN", active: true } } },
          },
        });
        if (activeSuperadmins <= 1)
          throw new AppError(409, "LAST_SUPERADMIN", "No puede retirar el último superadministrador activo");
      }
    }
    if (data.status === "ACTIVE" && previous.status !== "ACTIVE")
      throw new AppError(409, "USE_ACTIVATION_ENDPOINT", "Utilice la acción de activación del usuario");
    if (
      data.status &&
      data.status !== previous.status &&
      !req.auth!.permissions.includes("*") &&
      !req.auth!.permissions.includes("users.deactivate")
    )
      throw new AppError(403, "FORBIDDEN", "No tiene permiso para bloquear o desactivar usuarios");
    if (req.params.id === req.auth!.userId && data.status && data.status !== "ACTIVE")
      throw new AppError(409, "SELF_DEACTIVATION", "No puede bloquear o desactivar su propio usuario");
    if (
      data.status &&
      data.status !== "ACTIVE" &&
      previous.userRoles.some((assignment) => assignment.role.code === "SUPERADMIN")
    ) {
      const activeSuperadmins = await prisma.user.count({
        where: {
          status: "ACTIVE",
          deletedAt: null,
          userRoles: { some: { role: { code: "SUPERADMIN", active: true } } },
        },
      });
      if (activeSuperadmins <= 1)
        throw new AppError(409, "LAST_SUPERADMIN", "No puede desactivar el último superadministrador activo");
    }
    const normalizedDepartmentId = await validateUserRelations(
      data.departmentId !== undefined ? data.departmentId : previous.departmentId,
      data.employeeId !== undefined ? data.employeeId : previous.employeeId,
      req.params.id,
    );
    if (data.employeeId && data.departmentId === undefined) data.departmentId = normalizedDepartmentId;
    const user = await prisma.$transaction(async (tx) => {
      if (roleIds) {
        await tx.userRole.deleteMany({ where: { userId: req.params.id } });
        await tx.userRole.createMany({
          data: roleIds.map((roleId: string) => ({
            userId: req.params.id,
            roleId,
            assignedBy: req.auth!.userId,
          })),
        });
        await tx.session.updateMany({
          where: { userId: req.params.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      if (data.status && data.status !== previous.status) {
        await tx.session.updateMany({
          where: { userId: req.params.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      const saved = await tx.user.update({ where: { id: req.params.id }, data, select: safeSelect });
      await writeAudit(tx, {
        userId: req.auth!.userId,
        action: roleIds ? "UPDATE_PERMISSIONS" : "UPDATE",
        module: "USERS",
        entity: "User",
        recordId: saved.id,
        previousValues: previous,
        newValues: saved,
        ipAddress: req.ip,
      });
      return saved;
    });
    return ok(res, user);
  }),
);

usersRouter.delete(
  "/:id",
  requirePermission("users.deactivate"),
  asyncHandler(async (req, res) => {
    if (req.params.id === req.auth!.userId)
      throw new AppError(409, "SELF_DEACTIVATION", "No puede desactivar su propio usuario");
    const target = await prisma.user.findFirst({
      where: { id: req.params.id, deletedAt: null },
      include: { userRoles: { include: { role: true } } },
    });
    if (!target) throw new AppError(404, "NOT_FOUND", "Usuario no encontrado");
    if (
      target.userRoles.some((assignment) => protectedRoleCodes.has(assignment.role.code)) &&
      !req.auth!.roles.includes("SUPERADMIN")
    )
      throw new AppError(
        403,
        "PROTECTED_ADMINISTRATOR",
        "Solo un superadministrador puede desactivar otro administrador",
      );
    if (target.userRoles.some((assignment) => assignment.role.code === "SUPERADMIN")) {
      const activeSuperadmins = await prisma.user.count({
        where: {
          status: "ACTIVE",
          deletedAt: null,
          userRoles: { some: { role: { code: "SUPERADMIN", active: true } } },
        },
      });
      if (activeSuperadmins <= 1)
        throw new AppError(409, "LAST_SUPERADMIN", "No puede desactivar el último superadministrador activo");
    }
    await prisma.$transaction(async (tx) => {
      const saved = await tx.user.update({
        where: { id: req.params.id },
        data: { status: "INACTIVE", deletedAt: new Date() },
      });
      await tx.session.updateMany({
        where: { userId: req.params.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await writeAudit(tx, {
        userId: req.auth!.userId,
        action: "DEACTIVATE",
        module: "USERS",
        entity: "User",
        recordId: saved.id,
        newValues: { status: saved.status },
        ipAddress: req.ip,
      });
    });
    return ok(res, { message: "Usuario desactivado y sesiones revocadas" });
  }),
);

usersRouter.post(
  "/:id/activate",
  requirePermission("users.edit"),
  asyncHandler(async (req, res) => {
    const previous = await prisma.user.findUnique({ where: { id: req.params.id }, select: safeSelect });
    if (!previous) throw new AppError(404, "NOT_FOUND", "Usuario no encontrado");
    if (
      previous.userRoles.some((assignment) => protectedRoleCodes.has(assignment.role.code)) &&
      !req.auth!.roles.includes("SUPERADMIN")
    )
      throw new AppError(
        403,
        "PROTECTED_ADMINISTRATOR",
        "Solo un superadministrador puede activar otro administrador",
      );
    const saved = await prisma.$transaction(async (tx) => {
      const row = await tx.user.update({
        where: { id: req.params.id },
        data: { status: "ACTIVE", deletedAt: null, lockedUntil: null, failedAttempts: 0 },
        select: safeSelect,
      });
      await writeAudit(tx, {
        userId: req.auth!.userId,
        action: "ACTIVATE",
        module: "USERS",
        entity: "User",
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

usersRouter.post(
  "/:id/reset-password",
  requirePermission("users.reset-password"),
  validate({
    body: z.object({
      temporaryPassword: z
        .string()
        .min(12)
        .regex(/[A-Z]/)
        .regex(/[a-z]/)
        .regex(/\d/)
        .regex(/[^A-Za-z0-9]/),
    }),
  }),
  asyncHandler(async (req, res) => {
    const user = await prisma.user.findFirst({
      where: { id: req.params.id, deletedAt: null },
      include: { userRoles: { include: { role: true } } },
    });
    if (!user) throw new AppError(404, "NOT_FOUND", "Usuario no encontrado");
    if (
      user.userRoles.some((assignment) => protectedRoleCodes.has(assignment.role.code)) &&
      !req.auth!.roles.includes("SUPERADMIN")
    )
      throw new AppError(
        403,
        "PROTECTED_ADMINISTRATOR",
        "Solo un superadministrador puede restablecer la clave de otro administrador",
      );
    if (await bcrypt.compare(req.body.temporaryPassword, user.passwordHash))
      throw new AppError(422, "PASSWORD_REUSE", "La contraseña temporal debe ser diferente de la actual");
    const passwordHash = await bcrypt.hash(req.body.temporaryPassword, env.BCRYPT_ROUNDS);
    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash,
          mustChangePassword: true,
          failedAttempts: 0,
          lockedUntil: null,
        },
      });
      await tx.session.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.passwordResetToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      await writeAudit(tx, {
        userId: req.auth!.userId,
        action: "ADMIN_RESET_PASSWORD",
        module: "USERS",
        entity: "User",
        recordId: user.id,
        ipAddress: req.ip,
      });
    });
    return ok(res, { message: "Contraseña temporal establecida; las sesiones fueron revocadas" });
  }),
);
