import { randomUUID } from "node:crypto";
import bcrypt from "bcrypt";
import type { Request } from "express";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../utils/app-error.js";
import {
  randomToken,
  sha256,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from "../../utils/security.js";
import { writeAudit } from "../../services/audit.service.js";

const publicUserSelect = {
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
} as const;

const dummyPasswordHash = bcrypt.hashSync("SIMABI-invalid-password-2026!", env.BCRYPT_ROUNDS);

const accessFor = async (userId: string) => {
  const assignments = await prisma.userRole.findMany({
    where: { userId, role: { active: true } },
    include: { role: { include: { permissions: { include: { permission: true } } } } },
  });
  return {
    roles: assignments.map(({ role }) => role.code),
    permissions: [
      ...new Set(
        assignments.flatMap(({ role }) => role.permissions.map(({ permission }) => permission.code)),
      ),
    ],
  };
};

const issueSession = async (userId: string, req: Request, sessionId: string = randomUUID()) => {
  const access = await accessFor(userId);
  const refreshToken = signRefreshToken({ sub: userId, sid: sessionId, typ: "refresh" });
  const expiresAt = new Date(Date.now() + env.SESSION_DAYS * 86_400_000);
  await prisma.session.upsert({
    where: { id: sessionId },
    create: {
      id: sessionId,
      userId,
      refreshTokenHash: sha256(refreshToken),
      expiresAt,
      ipAddress: req.ip,
      userAgent: req.header("user-agent"),
    },
    update: { refreshTokenHash: sha256(refreshToken), expiresAt, revokedAt: null },
  });
  return {
    accessToken: signAccessToken({ sub: userId, sid: sessionId, typ: "access", ...access }),
    refreshToken,
    expiresIn: env.JWT_ACCESS_EXPIRES_IN,
    ...access,
  };
};

export const login = async (identifier: string, password: string, req: Request) => {
  const normalized = identifier.trim().toLowerCase();
  const user = await prisma.user.findFirst({
    where: { OR: [{ username: normalized }, { email: normalized }], deletedAt: null },
  });
  const now = new Date();
  if (!user) {
    await bcrypt.compare(password, dummyPasswordHash);
    await prisma.$transaction((tx) =>
      writeAudit(tx, {
        action: "LOGIN",
        module: "AUTH",
        entity: "User",
        result: "FAILURE",
        reason: "Usuario inexistente",
        ipAddress: req.ip,
        userAgent: req.header("user-agent"),
      }),
    );
    throw new AppError(401, "INVALID_CREDENTIALS", "Usuario o contraseña incorrectos");
  }
  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    await prisma.$transaction(async (tx) => {
      if (!user.lockedUntil || user.lockedUntil <= now) {
        const failed = await tx.user.update({
          where: { id: user.id },
          data: { failedAttempts: { increment: 1 }, lockedUntil: null },
          select: { failedAttempts: true },
        });
        if (failed.failedAttempts >= env.LOGIN_MAX_ATTEMPTS) {
          await tx.user.update({
            where: { id: user.id },
            data: {
              failedAttempts: 0,
              lockedUntil: new Date(Date.now() + env.LOGIN_LOCK_MINUTES * 60_000),
            },
          });
          const administrators = await tx.user.findMany({
            where: {
              status: "ACTIVE",
              deletedAt: null,
              userRoles: { some: { role: { code: "SUPERADMIN", active: true } } },
            },
            select: { id: true },
          });
          await tx.notification.createMany({
            data: administrators.map((administrator) => ({
              userId: administrator.id,
              type: "USER_BLOCKED",
              title: "Usuario bloqueado",
              message: `${user.username} fue bloqueado temporalmente por intentos fallidos`,
              entityType: "User",
              entityId: user.id,
              route: `/usuarios/${user.id}`,
              dedupeKey: `blocked:${administrator.id}:${user.id}:${now.toISOString().slice(0, 10)}`,
            })),
            skipDuplicates: true,
          });
        }
      }
      await writeAudit(tx, {
        userId: user.id,
        action: "LOGIN",
        module: "AUTH",
        entity: "User",
        recordId: user.id,
        result: "FAILURE",
        reason: "Contraseña incorrecta",
        ipAddress: req.ip,
        userAgent: req.header("user-agent"),
      });
    });
    throw new AppError(401, "INVALID_CREDENTIALS", "Usuario o contraseña incorrectos");
  }
  if (user.status !== "ACTIVE") throw new AppError(403, "USER_INACTIVE", "El usuario no está activo");
  if (user.lockedUntil && user.lockedUntil > now)
    throw new AppError(423, "USER_LOCKED", "Usuario bloqueado temporalmente por intentos fallidos");

  const [tokens, updated] = await Promise.all([
    issueSession(user.id, req),
    prisma.user.update({
      where: { id: user.id },
      data: { failedAttempts: 0, lockedUntil: null, lastAccessAt: now },
      select: publicUserSelect,
    }),
  ]);
  await prisma.$transaction((tx) =>
    writeAudit(tx, {
      userId: user.id,
      action: "LOGIN",
      module: "AUTH",
      entity: "User",
      recordId: user.id,
      result: "SUCCESS",
      ipAddress: req.ip,
      userAgent: req.header("user-agent"),
    }),
  );
  return { user: updated, ...tokens };
};

export const refresh = async (token: string, req: Request) => {
  let claims;
  try {
    claims = verifyRefreshToken(token);
  } catch {
    throw new AppError(401, "INVALID_REFRESH_TOKEN", "Token de renovación inválido o vencido");
  }
  if (claims.typ !== "refresh")
    throw new AppError(401, "INVALID_REFRESH_TOKEN", "Token de renovación inválido");
  const session = await prisma.session.findFirst({
    where: {
      id: claims.sid,
      userId: claims.sub,
      refreshTokenHash: sha256(token),
      revokedAt: null,
      expiresAt: { gt: new Date() },
    },
    include: { user: true },
  });
  if (!session || session.user.status !== "ACTIVE" || session.user.deletedAt)
    throw new AppError(401, "SESSION_EXPIRED", "La sesión ya no es válida");
  const access = await accessFor(claims.sub);
  const refreshToken = signRefreshToken({ sub: claims.sub, sid: claims.sid, typ: "refresh" });
  const expiresAt = new Date(Date.now() + env.SESSION_DAYS * 86_400_000);
  const rotated = await prisma.session.updateMany({
    where: {
      id: claims.sid,
      userId: claims.sub,
      refreshTokenHash: sha256(token),
      revokedAt: null,
      expiresAt: { gt: new Date() },
    },
    data: {
      refreshTokenHash: sha256(refreshToken),
      expiresAt,
      ipAddress: req.ip,
      userAgent: req.header("user-agent"),
    },
  });
  if (rotated.count !== 1)
    throw new AppError(401, "REFRESH_TOKEN_REUSED", "El token de renovación ya fue utilizado");
  return {
    accessToken: signAccessToken({ sub: claims.sub, sid: claims.sid, typ: "access", ...access }),
    refreshToken,
    expiresIn: env.JWT_ACCESS_EXPIRES_IN,
    ...access,
  };
};

export const logout = async (sessionId: string) => {
  await prisma.$transaction(async (tx) => {
    const session = await tx.session.findUnique({ where: { id: sessionId }, select: { userId: true } });
    if (!session) return;
    await tx.session.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await writeAudit(tx, {
      userId: session.userId,
      action: "LOGOUT",
      module: "AUTH",
      entity: "Session",
      recordId: sessionId,
    });
  });
};

export const me = async (userId: string) => {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: publicUserSelect });
  if (!user) throw new AppError(404, "USER_NOT_FOUND", "Usuario no encontrado");
  return { ...user, ...(await accessFor(userId)) };
};

export const changePassword = async (userId: string, currentPassword: string, newPassword: string) => {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !(await bcrypt.compare(currentPassword, user.passwordHash)))
    throw new AppError(422, "INVALID_CURRENT_PASSWORD", "La contraseña actual no es correcta");
  if (await bcrypt.compare(newPassword, user.passwordHash))
    throw new AppError(
      422,
      "PASSWORD_REUSE",
      "La nueva contraseña debe ser diferente de la contraseña actual",
    );
  const passwordHash = await bcrypt.hash(newPassword, env.BCRYPT_ROUNDS);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { passwordHash, mustChangePassword: false } });
    await tx.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
    await writeAudit(tx, {
      userId,
      action: "CHANGE_PASSWORD",
      module: "AUTH",
      entity: "User",
      recordId: userId,
    });
  });
};

export const forgotPassword = async (email: string) => {
  const user = await prisma.user.findFirst({
    where: { email: email.toLowerCase(), status: "ACTIVE", deletedAt: null },
  });
  if (!user) return {};
  const token = randomToken();
  await prisma.$transaction(async (tx) => {
    await tx.passwordResetToken.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    await tx.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash: sha256(token),
        expiresAt: new Date(Date.now() + 30 * 60_000),
      },
    });
    await writeAudit(tx, {
      userId: user.id,
      action: "REQUEST_PASSWORD_RESET",
      module: "AUTH",
      entity: "User",
      recordId: user.id,
    });
  });
  return env.NODE_ENV === "production" ? {} : { resetToken: token };
};

export const resetPassword = async (token: string, newPassword: string) => {
  const reset = await prisma.passwordResetToken.findFirst({
    where: { tokenHash: sha256(token), usedAt: null, expiresAt: { gt: new Date() } },
    include: { user: { select: { passwordHash: true } } },
  });
  if (!reset)
    throw new AppError(422, "INVALID_RESET_TOKEN", "El enlace de recuperación no es válido o venció");
  if (await bcrypt.compare(newPassword, reset.user.passwordHash))
    throw new AppError(422, "PASSWORD_REUSE", "La nueva contraseña debe ser diferente de la actual");
  const passwordHash = await bcrypt.hash(newPassword, env.BCRYPT_ROUNDS);
  await prisma.$transaction(async (tx) => {
    const consumed = await tx.passwordResetToken.updateMany({
      where: { id: reset.id, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (consumed.count !== 1)
      throw new AppError(422, "RESET_TOKEN_REUSED", "El enlace de recuperación ya fue utilizado");
    await tx.user.update({
      where: { id: reset.userId },
      data: { passwordHash, mustChangePassword: false, failedAttempts: 0, lockedUntil: null },
    });
    await tx.passwordResetToken.updateMany({
      where: { userId: reset.userId, usedAt: null },
      data: { usedAt: new Date() },
    });
    await tx.session.updateMany({
      where: { userId: reset.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await writeAudit(tx, {
      userId: reset.userId,
      action: "RESET_PASSWORD",
      module: "AUTH",
      entity: "User",
      recordId: reset.userId,
    });
  });
};
