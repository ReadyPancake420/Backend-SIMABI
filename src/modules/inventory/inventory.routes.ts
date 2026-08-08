import { Router } from "express";
import { prisma } from "../../config/prisma.js";
import { isDepartmentHead, requirePermission } from "../../middlewares/auth.js";
import { uuidParam, validate } from "../../middlewares/validate.js";
import { AppError } from "../../utils/app-error.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { created, ok, paginated, pagination } from "../../utils/response.js";
import {
  adjustmentSchema,
  assetUpdateSchema,
  entryQuerySchema,
  entrySchema,
  inventoryQuerySchema,
  movementQuerySchema,
  reasonSchema,
  supplyQuerySchema,
  supplyUpdateSchema,
} from "./inventory.schemas.js";
import {
  adjustSupply,
  cancelEntry,
  confirmEntry,
  createEntry,
  reserveAsset,
  updateAsset,
  updateSupply,
} from "./inventory.service.js";

export const inventoryRouter = Router();
inventoryRouter.param("id", uuidParam);

const assertInventoryScope = async (req: Express.Request, type: "asset" | "supply", id: string) => {
  if (!isDepartmentHead(req)) return;
  const departmentId = req.auth!.departmentId ?? "00000000-0000-0000-0000-000000000000";
  const allowed =
    type === "asset"
      ? await prisma.asset.count({ where: { id, departmentId, deletedAt: null } })
      : await prisma.supply.count({ where: { id, departmentId, deletedAt: null } });
  if (!allowed) throw new AppError(403, "DEPARTMENT_SCOPE", "El producto pertenece a otra dependencia");
};

inventoryRouter.get(
  "/entries",
  requirePermission("entries.view"),
  validate({ query: entryQuerySchema }),
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip, take } = pagination(req.query);
    const where = {
      ...(req.query.status ? { status: req.query.status as never } : {}),
      ...(req.query.purchaseId ? { purchaseId: req.query.purchaseId as string } : {}),
      ...(req.query.warehouseId ? { warehouseId: req.query.warehouseId as string } : {}),
      ...(req.query.from || req.query.to
        ? {
            receivedAt: {
              ...(req.query.from ? { gte: req.query.from as unknown as Date } : {}),
              ...(req.query.to ? { lte: req.query.to as unknown as Date } : {}),
            },
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      prisma.inventoryEntry.findMany({
        where,
        include: {
          purchase: { include: { supplier: true } },
          warehouse: true,
          receivedBy: { select: { id: true, firstName: true, lastName: true } },
          _count: { select: { details: true } },
        },
        skip,
        take,
        orderBy: { receivedAt: "desc" },
      }),
      prisma.inventoryEntry.count({ where }),
    ]);
    return paginated(res, rows, page, pageSize, total);
  }),
);
inventoryRouter.post(
  "/entries",
  requirePermission("entries.create"),
  validate({ body: entrySchema }),
  asyncHandler(async (req, res) => created(res, await createEntry(req.body, req.auth!.userId))),
);
inventoryRouter.post(
  "/entries/:id/cancel",
  requirePermission("entries.cancel"),
  validate({ body: reasonSchema }),
  asyncHandler(async (req, res) =>
    ok(res, await cancelEntry(req.params.id, req.body.reason, req.auth!.userId)),
  ),
);
inventoryRouter.get(
  "/entries/:id",
  requirePermission("entries.view"),
  asyncHandler(async (req, res) => {
    const row = await prisma.inventoryEntry.findUnique({
      where: { id: req.params.id },
      include: {
        purchase: { include: { supplier: true } },
        warehouse: true,
        receivedBy: { select: { id: true, firstName: true, lastName: true } },
        details: { include: { purchaseDetail: true, location: true, assetSpecs: true } },
      },
    });
    if (!row) throw new AppError(404, "NOT_FOUND", "Ingreso no encontrado");
    return ok(res, row);
  }),
);
inventoryRouter.post(
  "/entries/:id/confirm",
  requirePermission("entries.confirm"),
  asyncHandler(async (req, res) => ok(res, await confirmEntry(req.params.id, req.auth!.userId))),
);

inventoryRouter.get(
  "/assets",
  requirePermission("inventory.view"),
  validate({ query: inventoryQuerySchema }),
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip, take } = pagination(req.query);
    const search = req.query.search as string | undefined;
    const where = {
      deletedAt: null,
      ...(req.query.status ? { administrativeStatus: req.query.status as never } : {}),
      ...(req.query.categoryId ? { categoryId: req.query.categoryId as string } : {}),
      ...(req.query.warehouseId ? { warehouseId: req.query.warehouseId as string } : {}),
      ...(req.query.locationId ? { locationId: req.query.locationId as string } : {}),
      ...(req.query.departmentId ? { departmentId: req.query.departmentId as string } : {}),
      ...(req.query.employeeId ? { responsibleEmployeeId: req.query.employeeId as string } : {}),
      ...(isDepartmentHead(req)
        ? { departmentId: req.auth!.departmentId ?? "00000000-0000-0000-0000-000000000000" }
        : {}),
      ...(search
        ? {
            OR: [
              { inventoryCode: { contains: search, mode: "insensitive" as const } },
              { name: { contains: search, mode: "insensitive" as const } },
              { serialNumber: { contains: search, mode: "insensitive" as const } },
            ],
          }
        : {}),
    };
    const include = {
      category: true,
      brand: true,
      warehouse: true,
      location: true,
      department: true,
      responsibleEmployee: true,
    } as const;
    const [rows, total] = await Promise.all([
      prisma.asset.findMany({ where, include, skip, take, orderBy: { inventoryCode: "asc" } }),
      prisma.asset.count({ where }),
    ]);
    return paginated(res, rows, page, pageSize, total);
  }),
);

inventoryRouter.get(
  "/assets/:id",
  requirePermission("inventory.view"),
  asyncHandler(async (req, res) => {
    const row = await prisma.asset.findFirst({
      where: {
        id: req.params.id,
        deletedAt: null,
        ...(isDepartmentHead(req)
          ? { departmentId: req.auth!.departmentId ?? "00000000-0000-0000-0000-000000000000" }
          : {}),
      },
      include: {
        category: true,
        brand: true,
        warehouse: true,
        location: true,
        department: true,
        responsibleEmployee: true,
        purchaseDetail: { include: { purchase: { include: { supplier: true } } } },
        movements: {
          include: {
            performedBy: { select: { id: true, firstName: true, lastName: true } },
            authorizedBy: { select: { id: true, firstName: true, lastName: true } },
          },
          orderBy: { occurredAt: "desc" },
        },
        deliveryItems: { include: { delivery: true } },
        transfers: true,
        loans: true,
        maintenances: true,
        disposals: true,
      },
    });
    if (!row) throw new AppError(404, "NOT_FOUND", "Bien no encontrado");
    return ok(res, row);
  }),
);

inventoryRouter.patch(
  "/assets/:id",
  requirePermission("inventory.edit"),
  validate({ body: assetUpdateSchema }),
  asyncHandler(async (req, res) => {
    await assertInventoryScope(req, "asset", req.params.id);
    return ok(res, await updateAsset(req.params.id, req.body, req.auth!.userId));
  }),
);
inventoryRouter.post(
  "/assets/:id/reserve",
  requirePermission("inventory.reserve"),
  validate({ body: reasonSchema }),
  asyncHandler(async (req, res) => {
    await assertInventoryScope(req, "asset", req.params.id);
    return ok(res, await reserveAsset(req.params.id, true, req.body.reason, req.auth!.userId));
  }),
);
inventoryRouter.post(
  "/assets/:id/release",
  requirePermission("inventory.reserve"),
  validate({ body: reasonSchema }),
  asyncHandler(async (req, res) => {
    await assertInventoryScope(req, "asset", req.params.id);
    return ok(res, await reserveAsset(req.params.id, false, req.body.reason, req.auth!.userId));
  }),
);

inventoryRouter.get(
  "/supplies",
  requirePermission("inventory.view"),
  validate({ query: supplyQuerySchema }),
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip, take } = pagination(req.query);
    const search = req.query.search as string | undefined;
    const where = {
      deletedAt: null,
      active: true,
      ...(req.query.categoryId ? { categoryId: req.query.categoryId as string } : {}),
      ...(req.query.warehouseId ? { warehouseId: req.query.warehouseId as string } : {}),
      ...(req.query.locationId ? { locationId: req.query.locationId as string } : {}),
      ...(req.query.departmentId ? { departmentId: req.query.departmentId as string } : {}),
      ...(req.query.lowStock === "true" ? { stock: { lte: prisma.supply.fields.minimumStock } } : {}),
      ...(isDepartmentHead(req)
        ? { departmentId: req.auth!.departmentId ?? "00000000-0000-0000-0000-000000000000" }
        : {}),
      ...(search
        ? {
            OR: [
              { code: { contains: search, mode: "insensitive" as const } },
              { name: { contains: search, mode: "insensitive" as const } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      prisma.supply.findMany({
        where,
        include: { category: true, unit: true, warehouse: true, location: true, department: true },
        skip,
        take,
        orderBy: { name: "asc" },
      }),
      prisma.supply.count({ where }),
    ]);
    return paginated(res, rows, page, pageSize, total);
  }),
);

inventoryRouter.get(
  "/supplies/:id",
  requirePermission("inventory.view"),
  asyncHandler(async (req, res) => {
    await assertInventoryScope(req, "supply", req.params.id);
    const row = await prisma.supply.findFirst({
      where: { id: req.params.id, deletedAt: null },
      include: {
        category: true,
        unit: true,
        warehouse: true,
        location: true,
        department: true,
        purchaseDetail: { include: { purchase: { include: { supplier: true } } } },
        movements: {
          include: {
            performedBy: { select: { id: true, firstName: true, lastName: true } },
            authorizedBy: { select: { id: true, firstName: true, lastName: true } },
          },
          orderBy: { occurredAt: "desc" },
        },
      },
    });
    if (!row) throw new AppError(404, "NOT_FOUND", "Suministro no encontrado");
    return ok(res, row);
  }),
);

inventoryRouter.patch(
  "/supplies/:id",
  requirePermission("inventory.edit"),
  validate({ body: supplyUpdateSchema }),
  asyncHandler(async (req, res) => {
    await assertInventoryScope(req, "supply", req.params.id);
    return ok(res, await updateSupply(req.params.id, req.body, req.auth!.userId));
  }),
);

inventoryRouter.post(
  "/adjustments",
  requirePermission("inventory.adjust"),
  validate({ body: adjustmentSchema }),
  asyncHandler(async (req, res) => {
    await assertInventoryScope(req, "supply", req.body.supplyId);
    return created(res, await adjustSupply(req.body, req.auth!.userId));
  }),
);
inventoryRouter.get(
  "/movements",
  requirePermission("movements.view"),
  validate({ query: movementQuerySchema }),
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip, take } = pagination(req.query);
    const where = {
      ...(req.query.type ? { type: req.query.type as never } : {}),
      ...(req.query.assetId ? { assetId: req.query.assetId as string } : {}),
      ...(req.query.supplyId ? { supplyId: req.query.supplyId as string } : {}),
      ...(req.query.from || req.query.to
        ? {
            occurredAt: {
              ...(req.query.from ? { gte: req.query.from as unknown as Date } : {}),
              ...(req.query.to ? { lte: req.query.to as unknown as Date } : {}),
            },
          }
        : {}),
      AND: [
        ...(isDepartmentHead(req)
          ? [
              {
                OR: [
                  { originDepartmentId: req.auth!.departmentId },
                  { destinationDepartmentId: req.auth!.departmentId },
                ],
              },
            ]
          : []),
        ...(req.query.search
          ? [
              {
                OR: [
                  { reason: { contains: req.query.search as string, mode: "insensitive" as const } },
                  {
                    asset: {
                      inventoryCode: {
                        contains: req.query.search as string,
                        mode: "insensitive" as const,
                      },
                    },
                  },
                  {
                    supply: {
                      code: { contains: req.query.search as string, mode: "insensitive" as const },
                    },
                  },
                ],
              },
            ]
          : []),
      ],
    };
    const [rows, total] = await Promise.all([
      prisma.inventoryMovement.findMany({
        where,
        include: {
          asset: true,
          supply: true,
          performedBy: { select: { id: true, firstName: true, lastName: true } },
          authorizedBy: { select: { id: true, firstName: true, lastName: true } },
          originDepartment: true,
          destinationDepartment: true,
        },
        skip,
        take,
        orderBy: { occurredAt: "desc" },
      }),
      prisma.inventoryMovement.count({ where }),
    ]);
    return paginated(res, rows, page, pageSize, total);
  }),
);
