import { AsyncLocalStorage } from "node:async_hooks";
import type { RequestHandler } from "express";

export interface RequestContext {
  ipAddress?: string;
  userAgent?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export const requestContextMiddleware: RequestHandler = (req, _res, next) =>
  storage.run({ ipAddress: req.ip, userAgent: req.header("user-agent") }, next);

export const currentRequestContext = () => storage.getStore();

export const withRequestContext = <T>(context: RequestContext, operation: () => T) =>
  storage.run(context, operation);
