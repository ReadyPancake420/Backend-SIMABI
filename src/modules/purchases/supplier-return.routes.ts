import { Prisma } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { requirePermission } from "../../middlewares/auth.js";
import { uuidParam, validate } from "../../middlewares/validate.js";
import { writeAudit } from "../../services/audit.service.js";
import { AppError } from "../../utils/app-error.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { created, ok, paginated, pagination } from "../../utils/response.js";
import { nextCode } from "../../utils/sequence.js";

const createSchema = z
  .object({
    entryDetailId: z.string().uuid(),
    quantity: z.coerce.number().positive(),
    reason: z.string().trim().min(3).max(180),
    observations: z.string().trim().max(5000).optional().nullable(),
    returnedAt: z.coerce.date(),
  })
  .refine((value) => value.returnedAt <= new Date(), {
    path: ["returnedAt"],
    message: "La fecha de devolución no puede estar en el futuro",
  });

const listSchema = z
  .object({
    page: z.coerce.number().int().positive().optional(),
    pageSize: z.coerce.number().int().positive().max(100).optional(),
    search: z.string().trim().max(100).optional(),
    status: z.enum(["REGISTERED", "CANCELLED"]).optional(),
    purchaseId: z.string().uuid().optional(),
    supplierId: z.string().uuid().optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
  })
  .refine((value) => !value.from || !value.to || value.from <= value.to, {
    path: ["to"],
    message: "La fecha final debe ser posterior a la inicial",
  });

const include = {
  purchase: { include: { supplier: true } },
  purchaseDetail: true,
  entryDetail: { include: { entry: true } },
  createdBy: { select: { id: true, firstName: true, lastName: true } },
  cancelledBy: { select: { id: true, firstName: true, lastName: true } },
} as const;

export const supplierReturnRouter = Router();
supplierReturnRouter.param("id", uuidParam);

supplierReturnRouter.get(
  "/",
  requirePermission("supplier-returns.view"),
  validate({ query: listSchema }),
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip, take } = pagination(req.query);
    const search = req.query.search as string | undefined;
    const where = {
      ...(req.query.status ? { status: req.query.status as never } : {}),
      ...(req.query.purchaseId ? { purchaseId: req.query.purchaseId as string } : {}),
      ...(req.query.supplierId ? { purchase: { supplierId: req.query.supplierId as string } } : {}),
      ...(req.query.from || req.query.to
        ? {
            returnedAt: {
              ...(req.query.from ? { gte: req.query.from as unknown as Date } : {}),
              ...(req.query.to ? { lte: req.query.to as unknown as Date } : {}),
            },
          }
        : {}),
      ...(search
        ? {
            OR: [
              { code: { contains: search, mode: "insensitive" as const } },
              { reason: { contains: search, mode: "insensitive" as const } },
              { purchase: { code: { contains: search, mode: "insensitive" as const } } },
              { purchaseDetail: { name: { contains: search, mode: "insensitive" as const } } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      prisma.supplierReturn.findMany({ where, include, skip, take, orderBy: { returnedAt: "desc" } }),
      prisma.supplierReturn.count({ where }),
    ]);
    return paginated(res, rows, page, pageSize, total);
  }),
);

supplierReturnRouter.get(
  "/:id",
  requirePermission("supplier-returns.view"),
  asyncHandler(async (req, res) => {
    const row = await prisma.supplierReturn.findUnique({ where: { id: req.params.id }, include });
    if (!row) throw new AppError(404, "NOT_FOUND", "Devolución al proveedor no encontrada");
    return ok(res, row);
  }),
);

supplierReturnRouter.post(
  "/",
  requirePermission("supplier-returns.create"),
  validate({ body: createSchema }),
  asyncHandler(async (req, res) => {
    const row = await prisma.$transaction(
      async (tx) => {
        const detail = await tx.inventoryEntryDetail.findUnique({
          where: { id: req.body.entryDetailId },
          include: { entry: true, purchaseDetail: true },
        });
        if (!detail || detail.entry.status !== "CONFIRMED")
          throw new AppError(
            409,
            "INCIDENT_NOT_CONFIRMED",
            "La incidencia de recepción debe estar confirmada",
          );
        const incidentQuantity = detail.damagedQuantity.add(detail.rejectedQuantity);
        if (incidentQuantity.lessThanOrEqualTo(0))
          throw new AppError(409, "NO_RETURNABLE_INCIDENT", "El detalle no posee dañados o rechazados");
        const returned = await tx.supplierReturn.aggregate({
          where: { entryDetailId: detail.id, status: "REGISTERED" },
          _sum: { quantity: true },
        });
        const nextTotal = new Prisma.Decimal(returned._sum.quantity ?? 0).add(req.body.quantity);
        if (nextTotal.greaterThan(incidentQuantity))
          throw new AppError(
            409,
            "OVER_SUPPLIER_RETURN",
            "La devolución supera la cantidad dañada o rechazada pendiente",
          );
        const code = await nextCode(tx, "DVP");
        const saved = await tx.supplierReturn.create({
          data: {
            ...req.body,
            code,
            purchaseId: detail.entry.purchaseId,
            purchaseDetailId: detail.purchaseDetailId,
            createdById: req.auth!.userId,
          },
          include,
        });
        await writeAudit(tx, {
          userId: req.auth!.userId,
          action: "RETURN_TO_SUPPLIER",
          module: "PURCHASES",
          entity: "SupplierReturn",
          recordId: saved.id,
          newValues: saved,
          reason: req.body.reason,
          ipAddress: req.ip,
        });
        return saved;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    return created(res, row);
  }),
);

supplierReturnRouter.post(
  "/:id/cancel",
  requirePermission("supplier-returns.cancel"),
  validate({ body: z.object({ reason: z.string().trim().min(10).max(5000) }) }),
  asyncHandler(async (req, res) => {
    const saved = await prisma.$transaction(async (tx) => {
      const previous = await tx.supplierReturn.findUnique({ where: { id: req.params.id } });
      if (!previous || previous.status !== "REGISTERED")
        throw new AppError(409, "INVALID_STATE", "La devolución ya no puede anularse");
      const row = await tx.supplierReturn.update({
        where: { id: previous.id, status: "REGISTERED" },
        data: {
          status: "CANCELLED",
          cancelledById: req.auth!.userId,
          cancelledAt: new Date(),
          cancellationReason: req.body.reason,
        },
      });
      await writeAudit(tx, {
        userId: req.auth!.userId,
        action: "CANCEL_SUPPLIER_RETURN",
        module: "PURCHASES",
        entity: "SupplierReturn",
        recordId: row.id,
        previousValues: previous,
        newValues: row,
        reason: req.body.reason,
        ipAddress: req.ip,
      });
      return row;
    });
    return ok(res, saved);
  }),
);
