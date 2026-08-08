import { Router } from "express";
import { prisma } from "../../config/prisma.js";
import { requirePermission } from "../../middlewares/auth.js";
import { uuidParam, validate } from "../../middlewares/validate.js";
import { AppError } from "../../utils/app-error.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { created, ok, paginated, pagination } from "../../utils/response.js";
import {
  cancelSchema,
  purchaseQuerySchema,
  purchaseSchema,
  purchaseUpdateSchema,
} from "./purchase.schemas.js";
import { createPurchase, movePurchase, purchaseInclude, updatePurchase } from "./purchase.service.js";

export const purchaseRouter = Router();
purchaseRouter.param("id", uuidParam);

purchaseRouter.get(
  "/",
  requirePermission("purchases.view"),
  validate({ query: purchaseQuerySchema }),
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip, take } = pagination(req.query);
    const search = req.query.search as string | undefined;
    const where = {
      ...(req.query.status ? { status: req.query.status as never } : {}),
      ...(req.query.supplierId ? { supplierId: req.query.supplierId as string } : {}),
      ...(req.query.from || req.query.to
        ? {
            purchaseDate: {
              ...(req.query.from ? { gte: req.query.from as unknown as Date } : {}),
              ...(req.query.to ? { lte: req.query.to as unknown as Date } : {}),
            },
          }
        : {}),
      ...(search
        ? {
            OR: [
              { code: { contains: search, mode: "insensitive" as const } },
              { npg: { contains: search, mode: "insensitive" as const } },
              { invoiceNumber: { contains: search, mode: "insensitive" as const } },
              { supplier: { tradeName: { contains: search, mode: "insensitive" as const } } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      prisma.purchase.findMany({
        where,
        include: { supplier: true, _count: { select: { details: true, entries: true } } },
        skip,
        take,
        orderBy: { createdAt: "desc" },
      }),
      prisma.purchase.count({ where }),
    ]);
    return paginated(res, rows, page, pageSize, total);
  }),
);

purchaseRouter.post(
  "/",
  requirePermission("purchases.create"),
  validate({ body: purchaseSchema }),
  asyncHandler(async (req, res) =>
    created(res, await createPurchase(req.body, { userId: req.auth!.userId, ip: req.ip })),
  ),
);

purchaseRouter.get(
  "/:id",
  requirePermission("purchases.view"),
  asyncHandler(async (req, res) => {
    const row = await prisma.purchase.findUnique({ where: { id: req.params.id }, include: purchaseInclude });
    if (!row) throw new AppError(404, "NOT_FOUND", "Adquisición no encontrada");
    return ok(res, row);
  }),
);

purchaseRouter.put(
  "/:id",
  requirePermission("purchases.edit"),
  validate({ body: purchaseUpdateSchema }),
  asyncHandler(async (req, res) =>
    ok(res, await updatePurchase(req.params.id, req.body, { userId: req.auth!.userId, ip: req.ip })),
  ),
);
purchaseRouter.post(
  "/:id/register",
  requirePermission("purchases.edit"),
  asyncHandler(async (req, res) =>
    ok(res, await movePurchase(req.params.id, "REGISTERED", req.auth!.userId)),
  ),
);
purchaseRouter.post(
  "/:id/confirm",
  requirePermission("purchases.approve"),
  asyncHandler(async (req, res) => ok(res, await movePurchase(req.params.id, "CONFIRMED", req.auth!.userId))),
);
purchaseRouter.post(
  "/:id/cancel",
  requirePermission("purchases.cancel"),
  validate({ body: cancelSchema }),
  asyncHandler(async (req, res) =>
    ok(res, await movePurchase(req.params.id, "CANCELLED", req.auth!.userId, req.body.reason)),
  ),
);
