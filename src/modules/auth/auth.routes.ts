import { Router } from "express";
import { authenticate } from "../../middlewares/auth.js";
import { validate } from "../../middlewares/validate.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { ok } from "../../utils/response.js";
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  refreshSchema,
  resetPasswordSchema,
} from "./auth.schemas.js";
import * as service from "./auth.service.js";

export const authRouter = Router();

authRouter.post(
  "/login",
  validate({ body: loginSchema }),
  asyncHandler(async (req, res) => ok(res, await service.login(req.body.identifier, req.body.password, req))),
);
authRouter.post(
  "/refresh",
  validate({ body: refreshSchema }),
  asyncHandler(async (req, res) => ok(res, await service.refresh(req.body.refreshToken, req))),
);
authRouter.post(
  "/forgot-password",
  validate({ body: forgotPasswordSchema }),
  asyncHandler(async (req, res) => ok(res, await service.forgotPassword(req.body.email))),
);
authRouter.post(
  "/reset-password",
  validate({ body: resetPasswordSchema }),
  asyncHandler(async (req, res) => {
    await service.resetPassword(req.body.token, req.body.newPassword);
    return ok(res, { message: "Contraseña actualizada" });
  }),
);
authRouter.use(authenticate);
authRouter.get(
  "/me",
  asyncHandler(async (req, res) => ok(res, await service.me(req.auth!.userId))),
);
authRouter.post(
  "/logout",
  asyncHandler(async (req, res) => {
    await service.logout(req.auth!.sessionId);
    return ok(res, { message: "Sesión cerrada" });
  }),
);
authRouter.post(
  "/change-password",
  validate({ body: changePasswordSchema }),
  asyncHandler(async (req, res) => {
    await service.changePassword(req.auth!.userId, req.body.currentPassword, req.body.newPassword);
    return ok(res, { message: "Contraseña actualizada; inicie sesión nuevamente" });
  }),
);
