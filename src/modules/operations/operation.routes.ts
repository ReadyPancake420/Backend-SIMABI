import { Prisma } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { isDepartmentHead, requirePermission } from "../../middlewares/auth.js";
import { uuidParam, validate } from "../../middlewares/validate.js";
import { writeAudit } from "../../services/audit.service.js";
import { AppError } from "../../utils/app-error.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { created, ok, paginated, pagination } from "../../utils/response.js";
import {
  decisionSchema,
  deliverySchema,
  disposalDecisionSchema,
  disposalSchema,
  inventoryCountSchema,
  loanReturnSchema,
  loanSchema,
  maintenanceCompleteSchema,
  maintenanceSchema,
  physicalInventorySchema,
  returnSchema,
  transferSchema,
  unexpectedInventoryItemSchema,
} from "./operation.schemas.js";
import { effectiveLoanStatus } from "./operation.rules.js";
import {
  authorizeMaintenance,
  cancelLoan,
  cancelMaintenance,
  closePhysicalInventory,
  completeMaintenance,
  confirmDelivery,
  createDelivery,
  createLoan,
  createPhysicalInventory,
  createTransfer,
  decideDisposal,
  decideTransfer,
  requestDisposal,
  requestMaintenance,
  returnDeliveryItem,
  returnLoan,
  startMaintenance,
  submitDelivery,
} from "./operation.service.js";

const baseListQuery = z.object({
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().max(100).optional(),
  search: z.string().max(100).optional(),
});
const deliveryListQuery = baseListQuery.extend({
  status: z
    .enum(["DRAFT", "PENDING", "DELIVERED", "RECEIVED", "PARTIALLY_RETURNED", "RETURNED", "CANCELLED"])
    .optional(),
});
const transferListQuery = baseListQuery.extend({
  status: z.enum(["REQUESTED", "AUTHORIZED", "COMPLETED", "REJECTED", "CANCELLED"]).optional(),
});
const loanListQuery = baseListQuery.extend({
  status: z.enum(["ACTIVE", "OVERDUE", "RETURNED", "CANCELLED"]).optional(),
});
const maintenanceListQuery = baseListQuery.extend({
  status: z.enum(["REQUESTED", "AUTHORIZED", "IN_PROGRESS", "COMPLETED", "CANCELLED"]).optional(),
});
const disposalListQuery = baseListQuery.extend({
  status: z.enum(["REQUESTED", "UNDER_REVIEW", "AUTHORIZED", "REJECTED", "COMPLETED"]).optional(),
});
const physicalInventoryListQuery = baseListQuery.extend({
  status: z.enum(["DRAFT", "IN_PROGRESS", "PENDING_AUTHORIZATION", "CLOSED", "CANCELLED"]).optional(),
});
const list = (
  model: any,
  include: any,
  orderBy: any,
  extraWhere: (query: any, req: Express.Request) => any = () => ({}),
) =>
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip, take } = pagination(req.query);
    const where = {
      ...(req.query.status ? { status: req.query.status } : {}),
      ...extraWhere(req.query, req),
    };
    const [rows, total] = await Promise.all([
      model.findMany({ where, include, orderBy, skip, take }),
      model.count({ where }),
    ]);
    return paginated(res, rows, page, pageSize, total);
  });

const scopeAndSearch = (scope: object | null, search: unknown, fields: object[]) => ({
  AND: [
    ...(scope ? [scope] : []),
    ...(typeof search === "string" && search.trim() ? [{ OR: fields.map((field) => field) }] : []),
  ],
});

type DepartmentScopedEntity =
  | "delivery"
  | "transfer"
  | "loan"
  | "maintenance"
  | "disposal"
  | "physicalInventory"
  | "asset";

const assertDepartmentScope = async (req: Express.Request, entity: DepartmentScopedEntity, id: string) => {
  if (!isDepartmentHead(req)) return;
  const departmentId = req.auth!.departmentId;
  if (!departmentId)
    throw new AppError(403, "DEPARTMENT_SCOPE", "El usuario no tiene una dependencia asignada");
  const allowed =
    entity === "delivery"
      ? await prisma.delivery.count({ where: { id, departmentId } })
      : entity === "transfer"
        ? await prisma.transfer.count({
            where: {
              id,
              OR: [{ originDepartmentId: departmentId }, { destinationDepartmentId: departmentId }],
            },
          })
        : entity === "loan"
          ? await prisma.loan.count({ where: { id, departmentId } })
          : entity === "maintenance"
            ? await prisma.maintenanceRecord.count({ where: { id, departmentId } })
            : entity === "disposal"
              ? await prisma.disposal.count({ where: { id, departmentId } })
              : entity === "physicalInventory"
                ? await prisma.physicalInventory.count({ where: { id, departmentId } })
                : await prisma.asset.count({ where: { id, departmentId, deletedAt: null } });
  if (!allowed) throw new AppError(403, "DEPARTMENT_SCOPE", "El registro pertenece a otra dependencia");
};

export const operationRouter = Router();
operationRouter.param("id", uuidParam);
operationRouter.param("itemId", uuidParam);

operationRouter.get(
  "/deliveries",
  requirePermission("deliveries.view"),
  validate({ query: deliveryListQuery }),
  list(
    prisma.delivery,
    { department: true, employee: true, items: { include: { asset: true, supply: true } } },
    { createdAt: "desc" },
    (query, req) =>
      scopeAndSearch(isDepartmentHead(req) ? { departmentId: req.auth!.departmentId } : null, query.search, [
        { code: { contains: query.search, mode: "insensitive" } },
        { recipientName: { contains: query.search, mode: "insensitive" } },
        { department: { name: { contains: query.search, mode: "insensitive" } } },
      ]),
  ),
);
operationRouter.post(
  "/deliveries",
  requirePermission("deliveries.create"),
  validate({ body: deliverySchema }),
  asyncHandler(async (req, res) => {
    if (isDepartmentHead(req) && req.body.departmentId !== req.auth!.departmentId)
      throw new AppError(403, "DEPARTMENT_SCOPE", "Solo puede crear entregas para su dependencia");
    return created(res, await createDelivery(req.body, req.auth!.userId));
  }),
);
operationRouter.get(
  "/deliveries/:id",
  requirePermission("deliveries.view"),
  asyncHandler(async (req, res) => {
    const row = await prisma.delivery.findUnique({
      where: { id: req.params.id },
      include: {
        department: true,
        employee: true,
        deliveredBy: { select: { id: true, firstName: true, lastName: true } },
        confirmedBy: { select: { id: true, firstName: true, lastName: true } },
        items: { include: { asset: true, supply: true } },
        returns: true,
      },
    });
    if (!row) throw new AppError(404, "NOT_FOUND", "Entrega no encontrada");
    if (isDepartmentHead(req) && row.departmentId !== req.auth!.departmentId)
      throw new AppError(403, "DEPARTMENT_SCOPE", "La entrega pertenece a otra dependencia");
    return ok(res, row);
  }),
);
operationRouter.post(
  "/deliveries/:id/submit",
  requirePermission("deliveries.create"),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "delivery", req.params.id);
    return ok(res, await submitDelivery(req.params.id, req.auth!.userId));
  }),
);
operationRouter.post(
  "/deliveries/:id/confirm",
  requirePermission("deliveries.confirm"),
  asyncHandler(async (req, res) => {
    if (isDepartmentHead(req)) {
      const allowed = await prisma.delivery.count({
        where: { id: req.params.id, departmentId: req.auth!.departmentId! },
      });
      if (!allowed) throw new AppError(403, "DEPARTMENT_SCOPE", "La entrega pertenece a otra dependencia");
    }
    return ok(res, await confirmDelivery(req.params.id, req.auth!.userId));
  }),
);
operationRouter.post(
  "/deliveries/:id/returns",
  requirePermission("returns.create"),
  validate({ body: returnSchema }),
  asyncHandler(async (req, res) => {
    if (isDepartmentHead(req)) {
      const allowed = await prisma.delivery.count({
        where: { id: req.params.id, departmentId: req.auth!.departmentId! },
      });
      if (!allowed) throw new AppError(403, "DEPARTMENT_SCOPE", "La entrega pertenece a otra dependencia");
    }
    return created(res, await returnDeliveryItem(req.params.id, req.body, req.auth!.userId));
  }),
);
operationRouter.post(
  "/deliveries/:id/cancel",
  requirePermission("deliveries.cancel"),
  validate({ body: decisionSchema }),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "delivery", req.params.id);
    const delivery = await prisma.delivery.findUnique({ where: { id: req.params.id } });
    if (!delivery || !["DRAFT", "PENDING"].includes(delivery.status))
      throw new AppError(409, "INVALID_STATE", "Solo puede anularse una entrega no ejecutada");
    const saved = await prisma.$transaction(async (tx) => {
      const row = await tx.delivery.update({
        where: { id: delivery.id, status: delivery.status },
        data: {
          status: "CANCELLED",
          cancellationReason: req.body.reason,
          cancelledById: req.auth!.userId,
          cancelledAt: new Date(),
        },
      });
      await writeAudit(tx, {
        userId: req.auth!.userId,
        action: "CANCEL",
        module: "DELIVERIES",
        entity: "Delivery",
        recordId: row.id,
        previousValues: delivery,
        newValues: row,
        reason: req.body.reason,
      });
      return row;
    });
    return ok(res, saved);
  }),
);

operationRouter.get(
  "/returns",
  requirePermission("returns.view"),
  validate({ query: baseListQuery }),
  list(
    prisma.returnRecord,
    {
      delivery: true,
      asset: true,
      supply: true,
      employee: true,
      department: true,
      receivedBy: { select: { id: true, firstName: true, lastName: true } },
    },
    { returnedAt: "desc" },
    (query, req) =>
      scopeAndSearch(isDepartmentHead(req) ? { departmentId: req.auth!.departmentId } : null, query.search, [
        { code: { contains: query.search, mode: "insensitive" } },
        { asset: { inventoryCode: { contains: query.search, mode: "insensitive" } } },
        { supply: { code: { contains: query.search, mode: "insensitive" } } },
      ]),
  ),
);
operationRouter.get(
  "/returns/:id",
  requirePermission("returns.view"),
  asyncHandler(async (req, res) => {
    const row = await prisma.returnRecord.findFirst({
      where: {
        id: req.params.id,
        ...(isDepartmentHead(req) ? { departmentId: req.auth!.departmentId! } : {}),
      },
      include: {
        delivery: true,
        asset: true,
        supply: true,
        employee: true,
        department: true,
        receivedBy: { select: { id: true, firstName: true, lastName: true } },
      },
    });
    if (!row) throw new AppError(404, "NOT_FOUND", "Devolución no encontrada");
    return ok(res, row);
  }),
);

operationRouter.get(
  "/transfers",
  requirePermission("transfers.view"),
  validate({ query: transferListQuery }),
  list(
    prisma.transfer,
    {
      asset: true,
      originDepartment: true,
      destinationDepartment: true,
      previousEmployee: true,
      newEmployee: true,
      originLocation: true,
      destinationLocation: true,
    },
    { requestedAt: "desc" },
    (query, req) =>
      scopeAndSearch(
        isDepartmentHead(req)
          ? {
              OR: [
                { originDepartmentId: req.auth!.departmentId },
                { destinationDepartmentId: req.auth!.departmentId },
              ],
            }
          : null,
        query.search,
        [
          { code: { contains: query.search, mode: "insensitive" } },
          { asset: { inventoryCode: { contains: query.search, mode: "insensitive" } } },
          { reason: { contains: query.search, mode: "insensitive" } },
        ],
      ),
  ),
);
operationRouter.get(
  "/transfers/:id",
  requirePermission("transfers.view"),
  asyncHandler(async (req, res) => {
    const row = await prisma.transfer.findFirst({
      where: {
        id: req.params.id,
        ...(isDepartmentHead(req)
          ? {
              OR: [
                { originDepartmentId: req.auth!.departmentId },
                { destinationDepartmentId: req.auth!.departmentId },
              ],
            }
          : {}),
      },
      include: {
        asset: true,
        originDepartment: true,
        destinationDepartment: true,
        previousEmployee: true,
        newEmployee: true,
        originLocation: true,
        destinationLocation: true,
        requestedBy: { select: { id: true, firstName: true, lastName: true } },
        authorizedBy: { select: { id: true, firstName: true, lastName: true } },
        performedBy: { select: { id: true, firstName: true, lastName: true } },
      },
    });
    if (!row) throw new AppError(404, "NOT_FOUND", "Traslado no encontrado");
    return ok(res, row);
  }),
);
operationRouter.post(
  "/transfers",
  requirePermission("transfers.create"),
  validate({ body: transferSchema }),
  asyncHandler(async (req, res) => {
    if (isDepartmentHead(req)) {
      const allowed = await prisma.asset.count({
        where: { id: req.body.assetId, departmentId: req.auth!.departmentId, deletedAt: null },
      });
      if (!allowed) throw new AppError(403, "DEPARTMENT_SCOPE", "El bien pertenece a otra dependencia");
    }
    return created(res, await createTransfer(req.body, req.auth!.userId));
  }),
);
operationRouter.post(
  "/transfers/:id/authorize",
  requirePermission("transfers.approve"),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "transfer", req.params.id);
    return ok(res, await decideTransfer(req.params.id, "authorize", req.auth!.userId));
  }),
);
operationRouter.post(
  "/transfers/:id/complete",
  requirePermission("transfers.execute"),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "transfer", req.params.id);
    return ok(res, await decideTransfer(req.params.id, "complete", req.auth!.userId));
  }),
);
operationRouter.post(
  "/transfers/:id/reject",
  requirePermission("transfers.approve"),
  validate({ body: decisionSchema }),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "transfer", req.params.id);
    return ok(res, await decideTransfer(req.params.id, "reject", req.auth!.userId, req.body.reason));
  }),
);
operationRouter.post(
  "/transfers/:id/cancel",
  requirePermission("transfers.cancel"),
  validate({ body: decisionSchema }),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "transfer", req.params.id);
    return ok(res, await decideTransfer(req.params.id, "cancel", req.auth!.userId, req.body.reason));
  }),
);

operationRouter.get(
  "/loans",
  requirePermission("loans.view"),
  validate({ query: loanListQuery }),
  asyncHandler(async (req, res) => {
    const { page, pageSize, skip, take } = pagination(req.query);
    const now = new Date();
    const statusWhere =
      req.query.status === "OVERDUE"
        ? { OR: [{ status: "OVERDUE" as const }, { status: "ACTIVE" as const, dueAt: { lt: now } }] }
        : req.query.status === "ACTIVE"
          ? { status: "ACTIVE" as const, dueAt: { gte: now } }
          : req.query.status
            ? { status: req.query.status as never }
            : {};
    const where = {
      AND: [
        statusWhere,
        ...(isDepartmentHead(req) ? [{ departmentId: req.auth!.departmentId! }] : []),
        ...(typeof req.query.search === "string" && req.query.search
          ? [
              {
                OR: [
                  { code: { contains: req.query.search, mode: "insensitive" as const } },
                  { asset: { inventoryCode: { contains: req.query.search, mode: "insensitive" as const } } },
                  { employee: { firstName: { contains: req.query.search, mode: "insensitive" as const } } },
                  { employee: { lastName: { contains: req.query.search, mode: "insensitive" as const } } },
                ],
              },
            ]
          : []),
      ],
    };
    const [rows, total] = await Promise.all([
      prisma.loan.findMany({
        where,
        include: { asset: true, employee: true },
        orderBy: { deliveredAt: "desc" },
        skip,
        take,
      }),
      prisma.loan.count({ where }),
    ]);
    return paginated(
      res,
      rows.map((row) => ({ ...row, status: effectiveLoanStatus(row.status, row.dueAt) })),
      page,
      pageSize,
      total,
    );
  }),
);
operationRouter.get(
  "/loans/:id",
  requirePermission("loans.view"),
  asyncHandler(async (req, res) => {
    const row = await prisma.loan.findFirst({
      where: {
        id: req.params.id,
        ...(isDepartmentHead(req) ? { departmentId: req.auth!.departmentId! } : {}),
      },
      include: {
        asset: true,
        employee: { include: { department: true } },
        deliveredBy: { select: { id: true, firstName: true, lastName: true } },
        returnedBy: { select: { id: true, firstName: true, lastName: true } },
        cancelledBy: { select: { id: true, firstName: true, lastName: true } },
      },
    });
    if (!row) throw new AppError(404, "NOT_FOUND", "Préstamo no encontrado");
    return ok(res, { ...row, status: effectiveLoanStatus(row.status, row.dueAt) });
  }),
);
operationRouter.post(
  "/loans",
  requirePermission("loans.create"),
  validate({ body: loanSchema }),
  asyncHandler(async (req, res) => {
    if (isDepartmentHead(req)) {
      await assertDepartmentScope(req, "asset", req.body.assetId);
      const employee = await prisma.employee.count({
        where: {
          id: req.body.employeeId,
          departmentId: req.auth!.departmentId!,
          active: true,
          deletedAt: null,
        },
      });
      if (!employee) throw new AppError(403, "DEPARTMENT_SCOPE", "El empleado pertenece a otra dependencia");
    }
    return created(res, await createLoan(req.body, req.auth!.userId));
  }),
);
operationRouter.post(
  "/loans/:id/return",
  requirePermission("loans.return"),
  validate({ body: loanReturnSchema }),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "loan", req.params.id);
    return ok(res, await returnLoan(req.params.id, req.body, req.auth!.userId));
  }),
);
operationRouter.post(
  "/loans/:id/cancel",
  requirePermission("loans.cancel"),
  validate({ body: decisionSchema }),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "loan", req.params.id);
    return ok(res, await cancelLoan(req.params.id, req.body.reason, req.auth!.userId));
  }),
);

operationRouter.get(
  "/maintenance",
  requirePermission("maintenance.view"),
  validate({ query: maintenanceListQuery }),
  list(
    prisma.maintenanceRecord,
    {
      asset: true,
      supplier: true,
      requestedBy: { select: { id: true, firstName: true, lastName: true } },
      authorizedBy: { select: { id: true, firstName: true, lastName: true } },
    },
    { createdAt: "desc" },
    (query, req) =>
      scopeAndSearch(isDepartmentHead(req) ? { departmentId: req.auth!.departmentId } : null, query.search, [
        { code: { contains: query.search, mode: "insensitive" } },
        { asset: { inventoryCode: { contains: query.search, mode: "insensitive" } } },
        { failure: { contains: query.search, mode: "insensitive" } },
      ]),
  ),
);
operationRouter.get(
  "/maintenance/:id",
  requirePermission("maintenance.view"),
  asyncHandler(async (req, res) => {
    const row = await prisma.maintenanceRecord.findFirst({
      where: {
        id: req.params.id,
        ...(isDepartmentHead(req) ? { departmentId: req.auth!.departmentId } : {}),
      },
      include: {
        asset: true,
        supplier: true,
        requestedBy: { select: { id: true, firstName: true, lastName: true } },
        authorizedBy: { select: { id: true, firstName: true, lastName: true } },
        cancelledBy: { select: { id: true, firstName: true, lastName: true } },
      },
    });
    if (!row) throw new AppError(404, "NOT_FOUND", "Mantenimiento no encontrado");
    return ok(res, row);
  }),
);
operationRouter.post(
  "/maintenance",
  requirePermission("maintenance.create"),
  validate({ body: maintenanceSchema }),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "asset", req.body.assetId);
    return created(res, await requestMaintenance(req.body, req.auth!.userId));
  }),
);
operationRouter.post(
  "/maintenance/:id/authorize",
  requirePermission("maintenance.approve"),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "maintenance", req.params.id);
    return ok(res, await authorizeMaintenance(req.params.id, req.auth!.userId));
  }),
);
operationRouter.post(
  "/maintenance/:id/start",
  requirePermission("maintenance.execute"),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "maintenance", req.params.id);
    return ok(res, await startMaintenance(req.params.id, req.auth!.userId));
  }),
);
operationRouter.post(
  "/maintenance/:id/complete",
  requirePermission("maintenance.complete"),
  validate({ body: maintenanceCompleteSchema }),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "maintenance", req.params.id);
    return ok(res, await completeMaintenance(req.params.id, req.body, req.auth!.userId));
  }),
);
operationRouter.post(
  "/maintenance/:id/cancel",
  requirePermission("maintenance.cancel"),
  validate({ body: decisionSchema }),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "maintenance", req.params.id);
    return ok(res, await cancelMaintenance(req.params.id, req.body.reason, req.auth!.userId));
  }),
);

operationRouter.get(
  "/disposals",
  requirePermission("disposals.view"),
  validate({ query: disposalListQuery }),
  list(
    prisma.disposal,
    {
      asset: true,
      requestedBy: { select: { id: true, firstName: true, lastName: true } },
      authorizedBy: { select: { id: true, firstName: true, lastName: true } },
      finalizedBy: { select: { id: true, firstName: true, lastName: true } },
    },
    { requestedAt: "desc" },
    (query, req) =>
      scopeAndSearch(isDepartmentHead(req) ? { departmentId: req.auth!.departmentId } : null, query.search, [
        { code: { contains: query.search, mode: "insensitive" } },
        { asset: { inventoryCode: { contains: query.search, mode: "insensitive" } } },
        { reason: { contains: query.search, mode: "insensitive" } },
      ]),
  ),
);
operationRouter.get(
  "/disposals/:id",
  requirePermission("disposals.view"),
  asyncHandler(async (req, res) => {
    const row = await prisma.disposal.findFirst({
      where: {
        id: req.params.id,
        ...(isDepartmentHead(req) ? { departmentId: req.auth!.departmentId } : {}),
      },
      include: {
        asset: true,
        requestedBy: { select: { id: true, firstName: true, lastName: true } },
        authorizedBy: { select: { id: true, firstName: true, lastName: true } },
        finalizedBy: { select: { id: true, firstName: true, lastName: true } },
      },
    });
    if (!row) throw new AppError(404, "NOT_FOUND", "Solicitud de baja no encontrada");
    return ok(res, row);
  }),
);
operationRouter.post(
  "/disposals",
  requirePermission("disposals.create"),
  validate({ body: disposalSchema }),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "asset", req.body.assetId);
    return created(res, await requestDisposal(req.body, req.auth!.userId));
  }),
);
operationRouter.post(
  "/disposals/:id/authorize",
  requirePermission("disposals.approve"),
  validate({ body: disposalDecisionSchema }),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "disposal", req.params.id);
    return ok(res, await decideDisposal(req.params.id, "authorize", req.body.resolution, req.auth!.userId));
  }),
);
operationRouter.post(
  "/disposals/:id/reject",
  requirePermission("disposals.approve"),
  validate({ body: disposalDecisionSchema }),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "disposal", req.params.id);
    return ok(res, await decideDisposal(req.params.id, "reject", req.body.resolution, req.auth!.userId));
  }),
);
operationRouter.post(
  "/disposals/:id/complete",
  requirePermission("disposals.complete"),
  validate({ body: disposalDecisionSchema }),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "disposal", req.params.id);
    return ok(res, await decideDisposal(req.params.id, "complete", req.body.resolution, req.auth!.userId));
  }),
);

operationRouter.get(
  "/physical-inventories",
  requirePermission("audits.view"),
  validate({ query: physicalInventoryListQuery }),
  list(
    prisma.physicalInventory,
    {
      warehouse: true,
      department: true,
      location: true,
      responsible: { select: { id: true, firstName: true, lastName: true } },
      _count: { select: { items: true } },
    },
    { createdAt: "desc" },
    (query, req) =>
      scopeAndSearch(isDepartmentHead(req) ? { departmentId: req.auth!.departmentId } : null, query.search, [
        { code: { contains: query.search, mode: "insensitive" } },
        { observations: { contains: query.search, mode: "insensitive" } },
      ]),
  ),
);
operationRouter.post(
  "/physical-inventories",
  requirePermission("audits.create"),
  validate({ body: physicalInventorySchema }),
  asyncHandler(async (req, res) => {
    if (isDepartmentHead(req) && req.body.departmentId !== req.auth!.departmentId)
      throw new AppError(403, "DEPARTMENT_SCOPE", "Solo puede iniciar inventarios físicos de su dependencia");
    return created(res, await createPhysicalInventory(req.body, req.auth!.userId));
  }),
);
operationRouter.get(
  "/physical-inventories/:id",
  requirePermission("audits.view"),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "physicalInventory", req.params.id);
    const row = await prisma.physicalInventory.findUnique({
      where: { id: req.params.id },
      include: {
        warehouse: true,
        department: true,
        location: true,
        responsible: { select: { id: true, firstName: true, lastName: true } },
        authorizedBy: { select: { id: true, firstName: true, lastName: true } },
        items: { include: { asset: true, supply: true } },
      },
    });
    if (!row) throw new AppError(404, "NOT_FOUND", "Inventario físico no encontrado");
    return ok(res, row);
  }),
);
operationRouter.patch(
  "/physical-inventories/:id/items/:itemId",
  requirePermission("audits.count"),
  validate({ body: inventoryCountSchema }),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "physicalInventory", req.params.id);
    const item = await prisma.$transaction(
      async (tx) => {
        const inventory = await tx.physicalInventory.findUnique({ where: { id: req.params.id } });
        if (!inventory || inventory.status !== "IN_PROGRESS")
          throw new AppError(409, "INVALID_STATE", "La jornada no está en conteo");
        const current = await tx.physicalInventoryItem.findFirst({
          where: { id: req.params.itemId, physicalInventoryId: req.params.id },
        });
        if (!current) throw new AppError(404, "NOT_FOUND", "Detalle de conteo no encontrado");
        if (current.assetId && ![0, 1].includes(Number(req.body.countedQuantity)))
          throw new AppError(422, "INVALID_ASSET_COUNT", "Un bien individual solo puede contarse como 0 o 1");
        const saved = await tx.physicalInventoryItem.update({
          where: { id: current.id },
          data: { ...req.body, countedAt: new Date(), countedById: req.auth!.userId },
        });
        await writeAudit(tx, {
          userId: req.auth!.userId,
          action: "COUNT",
          module: "AUDITS",
          entity: "PhysicalInventoryItem",
          recordId: saved.id,
          previousValues: current,
          newValues: saved,
        });
        return saved;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    return ok(res, item);
  }),
);
operationRouter.post(
  "/physical-inventories/:id/unexpected-items",
  requirePermission("audits.count"),
  validate({ body: unexpectedInventoryItemSchema }),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "physicalInventory", req.params.id);
    if (req.body.assetId && req.body.countedQuantity !== 1)
      throw new AppError(422, "INVALID_ASSET_COUNT", "Un bien individual se registra por una unidad");
    const item = await prisma.$transaction(
      async (tx) => {
        const inventory = await tx.physicalInventory.findUnique({ where: { id: req.params.id } });
        if (!inventory || inventory.status !== "IN_PROGRESS")
          throw new AppError(409, "INVALID_STATE", "La jornada no está en conteo");
        const duplicate = await tx.physicalInventoryItem.findFirst({
          where: {
            physicalInventoryId: req.params.id,
            OR: [
              ...(req.body.assetId ? [{ assetId: req.body.assetId }] : []),
              ...(req.body.supplyId ? [{ supplyId: req.body.supplyId }] : []),
              { unexpectedCode: req.body.unexpectedCode },
            ],
          },
        });
        if (duplicate) throw new AppError(409, "DUPLICATE_FINDING", "El hallazgo ya fue registrado");
        const saved = await tx.physicalInventoryItem.create({
          data: {
            ...req.body,
            physicalInventoryId: req.params.id,
            expectedQuantity: 0,
            countedAt: new Date(),
            countedById: req.auth!.userId,
          },
        });
        await writeAudit(tx, {
          userId: req.auth!.userId,
          action: "REGISTER_SURPLUS",
          module: "AUDITS",
          entity: "PhysicalInventoryItem",
          recordId: saved.id,
          newValues: saved,
        });
        return saved;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    return created(res, item);
  }),
);
operationRouter.post(
  "/physical-inventories/:id/submit",
  requirePermission("audits.count"),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "physicalInventory", req.params.id);
    await prisma.$transaction(
      async (tx) => {
        const inventory = await tx.physicalInventory.findUnique({ where: { id: req.params.id } });
        if (!inventory || inventory.status !== "IN_PROGRESS")
          throw new AppError(409, "INVALID_STATE", "La jornada no está en conteo");
        const missing = await tx.physicalInventoryItem.count({
          where: { physicalInventoryId: req.params.id, countedAt: null },
        });
        if (missing) throw new AppError(409, "INCOMPLETE_COUNT", `Faltan ${missing} registros por contar`);
        await tx.physicalInventory.update({
          where: { id: inventory.id, status: "IN_PROGRESS" },
          data: { status: "PENDING_AUTHORIZATION" },
        });
        await writeAudit(tx, {
          userId: req.auth!.userId,
          action: "SUBMIT",
          module: "AUDITS",
          entity: "PhysicalInventory",
          recordId: inventory.id,
          previousValues: inventory,
          newValues: { status: "PENDING_AUTHORIZATION" },
          ipAddress: req.ip,
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    return ok(res, { message: "Inventario enviado a autorización" });
  }),
);
operationRouter.post(
  "/physical-inventories/:id/close",
  requirePermission("audits.approve"),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "physicalInventory", req.params.id);
    return ok(res, await closePhysicalInventory(req.params.id, req.auth!.userId));
  }),
);
operationRouter.post(
  "/physical-inventories/:id/cancel",
  requirePermission("audits.cancel"),
  validate({ body: decisionSchema }),
  asyncHandler(async (req, res) => {
    await assertDepartmentScope(req, "physicalInventory", req.params.id);
    const inventory = await prisma.physicalInventory.findUnique({ where: { id: req.params.id } });
    if (!inventory || !["DRAFT", "IN_PROGRESS", "PENDING_AUTHORIZATION"].includes(inventory.status))
      throw new AppError(409, "INVALID_STATE", "La jornada ya no puede anularse");
    const saved = await prisma.$transaction(async (tx) => {
      const row = await tx.physicalInventory.update({
        where: { id: inventory.id, status: inventory.status },
        data: {
          status: "CANCELLED",
          cancellationReason: req.body.reason,
          cancelledById: req.auth!.userId,
          cancelledAt: new Date(),
        },
      });
      await writeAudit(tx, {
        userId: req.auth!.userId,
        action: "CANCEL",
        module: "AUDITS",
        entity: "PhysicalInventory",
        recordId: row.id,
        previousValues: inventory,
        newValues: row,
        reason: req.body.reason,
      });
      return row;
    });
    return ok(res, saved);
  }),
);
