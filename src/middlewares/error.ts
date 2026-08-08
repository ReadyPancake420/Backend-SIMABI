import { Prisma } from "@prisma/client";
import type { ErrorRequestHandler, RequestHandler } from "express";
import multer from "multer";
import { env } from "../config/env.js";
import { AppError } from "../utils/app-error.js";

export const notFound: RequestHandler = (req, _res, next) =>
  next(new AppError(404, "ROUTE_NOT_FOUND", `No existe la ruta ${req.method} ${req.originalUrl}`));

export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  let normalized = error;
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2002")
      normalized = new AppError(
        409,
        "DUPLICATE_RECORD",
        "Ya existe un registro con esos datos únicos",
        error.meta,
      );
    if (error.code === "P2003")
      normalized = new AppError(
        409,
        "RELATED_RECORD",
        "La operación afecta registros relacionados",
        error.meta,
      );
    if (error.code === "P2023")
      normalized = new AppError(422, "INVALID_IDENTIFIER", "El identificador enviado no es válido");
    if (error.code === "P2025") normalized = new AppError(404, "NOT_FOUND", "Registro no encontrado");
    if (error.code === "P2034")
      normalized = new AppError(
        409,
        "CONCURRENT_OPERATION",
        "Otro usuario modificó el registro; actualice la pantalla e intente nuevamente",
      );
  }
  if (error instanceof multer.MulterError) {
    normalized = new AppError(
      422,
      "UPLOAD_ERROR",
      error.code === "LIMIT_FILE_SIZE" ? "El archivo excede el tamaño permitido" : error.message,
    );
  }
  const appError =
    normalized instanceof AppError
      ? normalized
      : new AppError(500, "INTERNAL_ERROR", "Ocurrió un error interno");
  if (env.NODE_ENV !== "test" && appError.statusCode >= 500) console.error(error);
  res.status(appError.statusCode).json({
    success: false,
    error: {
      code: appError.code,
      message: appError.message,
      ...(appError.details ? { details: appError.details } : {}),
      ...(env.NODE_ENV === "development" && !(error instanceof AppError) ? { debug: String(error) } : {}),
    },
  });
};
