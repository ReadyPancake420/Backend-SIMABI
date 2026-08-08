import type { RequestHandler, RequestParamHandler } from "express";
import { ZodError, type ZodTypeAny } from "zod";
import { AppError } from "../utils/app-error.js";

export const validate =
  (schema: { body?: ZodTypeAny; query?: ZodTypeAny; params?: ZodTypeAny }): RequestHandler =>
  (req, _res, next) => {
    try {
      if (schema.body) req.body = schema.body.parse(req.body);
      if (schema.query) {
        const parsed = schema.query.parse(req.query) as Record<string, unknown>;
        for (const key of Object.keys(req.query)) delete req.query[key];
        Object.assign(req.query, parsed);
      }
      if (schema.params) Object.assign(req.params, schema.params.parse(req.params));
      next();
    } catch (error) {
      const details =
        error instanceof ZodError
          ? error.issues.map((issue) => ({
              path: issue.path.join("."),
              message: issue.message,
              code: issue.code,
            }))
          : undefined;
      next(new AppError(422, "VALIDATION_ERROR", "Los datos enviados no son válidos", details));
    }
  };

export const uuidParam: RequestParamHandler = (_req, _res, next, value, name) => {
  const valid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
  next(
    valid ? undefined : new AppError(422, "INVALID_IDENTIFIER", `El parámetro ${name} no es un UUID válido`),
  );
};
