import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { ParamsFlatDictionary } from "express-serve-static-core";

export const asyncHandler =
  (
    handler: (req: Request<ParamsFlatDictionary>, res: Response, next: NextFunction) => Promise<unknown>,
  ): RequestHandler =>
  (req, res, next) =>
    void Promise.resolve(handler(req as Request<ParamsFlatDictionary>, res, next)).catch(next);
