import type { RequestHandler } from "express";
import { prisma } from "../config/prisma.js";
import { AppError } from "../utils/app-error.js";
import { verifyAccessToken } from "../utils/security.js";

export const authenticate: RequestHandler = async (req, _res, next) => {
  try {
    const header = req.header("authorization");
    if (!header?.startsWith("Bearer "))
      throw new AppError(401, "UNAUTHENTICATED", "Se requiere autenticación");
    const claims = verifyAccessToken(header.slice(7));
    if (claims.typ !== "access") throw new AppError(401, "INVALID_TOKEN", "Token inválido");
    const session = await prisma.session.findFirst({
      where: { id: claims.sid, userId: claims.sub, revokedAt: null, expiresAt: { gt: new Date() } },
      include: { user: true },
    });
    if (!session || session.user.status !== "ACTIVE" || session.user.deletedAt) {
      throw new AppError(401, "SESSION_EXPIRED", "La sesión ya no es válida");
    }
    req.auth = {
      userId: claims.sub,
      sessionId: claims.sid,
      departmentId: session.user.departmentId,
      mustChangePassword: session.user.mustChangePassword,
      roles: claims.roles,
      permissions: claims.permissions,
    };
    next();
  } catch (error) {
    next(error instanceof AppError ? error : new AppError(401, "INVALID_TOKEN", "Token inválido o vencido"));
  }
};

export const requirePasswordChanged: RequestHandler = (req, _res, next) => {
  if (req.auth?.mustChangePassword)
    return next(
      new AppError(
        403,
        "PASSWORD_CHANGE_REQUIRED",
        "Debe cambiar la contraseña temporal antes de utilizar el sistema",
      ),
    );
  next();
};

export const requirePermission =
  (...required: string[]): RequestHandler =>
  (req, _res, next) => {
    const granted = req.auth?.permissions ?? [];
    if (!required.some((permission) => granted.includes("*") || granted.includes(permission))) {
      return next(new AppError(403, "FORBIDDEN", "No tiene permiso para realizar esta acción"));
    }
    next();
  };

export const requireAllPermissions =
  (...required: string[]): RequestHandler =>
  (req, _res, next) => {
    const granted = req.auth?.permissions ?? [];
    if (!(granted.includes("*") || required.every((permission) => granted.includes(permission)))) {
      return next(new AppError(403, "FORBIDDEN", "No tiene todos los permisos requeridos para esta acción"));
    }
    next();
  };

export const isDepartmentHead = (req: Express.Request) =>
  Boolean(
    req.auth?.roles.includes("DEPARTMENT_HEAD") &&
      !req.auth.roles.some((role) => ["SUPERADMIN", "ADMIN_MUNICIPAL"].includes(role)),
  );
