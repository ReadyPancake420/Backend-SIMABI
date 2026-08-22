import type { PrismaClient } from "@prisma/client";
import { Router } from "express";
import type { ZodObject } from "zod";
import { prisma } from "../../config/prisma.js";
import { isDepartmentHead, requirePermission } from "../../middlewares/auth.js";
import { uuidParam, validate } from "../../middlewares/validate.js";
import { writeAudit } from "../../services/audit.service.js";
import { AppError } from "../../utils/app-error.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { created, ok, paginated, pagination } from "../../utils/response.js";
import { catalogQuerySchema, catalogSchemas } from "./catalog.schemas.js";

type CatalogName = keyof typeof catalogSchemas;
type DelegateName =
  | "department"
  | "employee"
  | "supplier"
  | "category"
  | "brand"
  | "unit"
  | "warehouse"
  | "location";

const definitions: Record<CatalogName, { delegate: DelegateName; search: string[]; include?: object }> = {
  departments: {
    delegate: "department",
    search: ["code", "name"],
    include: { manager: { select: { id: true, code: true, firstName: true, lastName: true } } },
  },
  employees: {
    delegate: "employee",
    search: ["code", "firstName", "lastName", "dpi"],
    include: { department: { select: { id: true, code: true, name: true } } },
  },
  suppliers: { delegate: "supplier", search: ["nit", "tradeName", "legalName"] },
  categories: {
    delegate: "category",
    search: ["code", "name"],
    include: { parent: { select: { id: true, code: true, name: true } } },
  },
  brands: { delegate: "brand", search: ["name"] },
  units: { delegate: "unit", search: ["code", "name", "symbol"] },
  warehouses: { delegate: "warehouse", search: ["code", "name", "responsible"] },
  locations: {
    delegate: "location",
    search: ["code", "name"],
    include: { warehouse: { select: { id: true, code: true, name: true } } },
  },
};

const delegate = (db: PrismaClient, name: DelegateName) => (db as any)[name] as any;

const sanitizeEmployee = (row: any, canViewPersonalData: boolean) => {
  if (canViewPersonalData) return row;
  const safe = { ...row };
  delete safe.dpi;
  delete safe.email;
  delete safe.phone;
  return safe;
};

const validateCatalogRelations = async (
  tx: any,
  name: CatalogName,
  data: Record<string, unknown>,
  currentId?: string,
) => {
  if (name === "employees" && data.departmentId) {
    const department = await tx.department.findFirst({
      where: { id: data.departmentId, active: true, deletedAt: null },
    });
    if (!department) throw new AppError(422, "INVALID_DEPARTMENT", "La dependencia no está activa");
  }
  if (name === "locations" && data.warehouseId) {
    const warehouse = await tx.warehouse.findFirst({
      where: { id: data.warehouseId, active: true, deletedAt: null },
    });
    if (!warehouse) throw new AppError(422, "INVALID_WAREHOUSE", "La bodega no está activa");
  }
  if (name === "categories" && data.parentId) {
    if (data.parentId === currentId)
      throw new AppError(422, "CATEGORY_CYCLE", "Una categoría no puede ser su propia superior");
    const parent = await tx.category.findFirst({
      where: { id: data.parentId, active: true, deletedAt: null },
    });
    if (!parent) throw new AppError(422, "INVALID_PARENT", "La categoría superior no está activa");
    let ancestor = parent;
    for (let depth = 0; ancestor.parentId && depth < 50; depth += 1) {
      if (ancestor.parentId === currentId)
        throw new AppError(422, "CATEGORY_CYCLE", "La jerarquía de categorías formaría un ciclo");
      const next = await tx.category.findUnique({ where: { id: ancestor.parentId } });
      if (!next) break;
      ancestor = next;
    }
  }
  if (name === "departments" && data.managerId) {
    if (!currentId)
      throw new AppError(
        422,
        "MANAGER_ASSIGNMENT_ORDER",
        "Cree la dependencia, traslade al empleado y luego asígnelo como encargado",
      );
    const manager = await tx.employee.findFirst({
      where: { id: data.managerId, active: true, deletedAt: null },
    });
    if (!manager) throw new AppError(422, "INVALID_MANAGER", "El encargado no está activo");
    if (currentId && manager.departmentId !== currentId)
      throw new AppError(422, "MANAGER_DEPARTMENT_MISMATCH", "El encargado debe pertenecer a la dependencia");
  }
};

export const catalogRouter = Router();

for (const [name, definition] of Object.entries(definitions) as [
  CatalogName,
  (typeof definitions)[CatalogName],
][]) {
  const router = Router();
  router.param("id", uuidParam);
  const schema = catalogSchemas[name] as ZodObject<any>;

  router.get(
    "/",
    requirePermission(`${name}.view`, "catalogs.view"),
    validate({ query: catalogQuerySchema }),
    asyncHandler(async (req, res) => {
      const { page, pageSize, skip, take } = pagination(req.query);
      const search = typeof req.query.search === "string" ? req.query.search : undefined;
      const includeInactive =
        req.query.includeInactive === "true" || req.query.active === "false";
      const where: Record<string, unknown> = includeInactive
        ? {}
        : { deletedAt: null };
      if (name === "employees" && isDepartmentHead(req)) where.departmentId = req.auth!.departmentId;
      if (req.query.active) where.active = req.query.active === "true";
      else if (req.query.includeInactive !== "true") where.active = true;
      if (search) {
        const searchableFields =
          name === "employees" && !req.auth!.permissions.includes("employees.personal.view")
            ? definition.search.filter((field) => field !== "dpi")
            : definition.search;
        where.OR = searchableFields.map((field) => ({ [field]: { contains: search, mode: "insensitive" } }));
      }
      const model = delegate(prisma, definition.delegate);
      const [rows, total] = await Promise.all([
        model.findMany({
          where,
          include: definition.include,
          skip,
          take,
          orderBy: [{ active: "desc" }, { createdAt: "desc" }],
        }),
        model.count({ where }),
      ]);
      return paginated(
        res,
        name === "employees"
          ? rows.map((row: any) =>
              sanitizeEmployee(row, req.auth!.permissions.includes("employees.personal.view")),
            )
          : rows,
        page,
        pageSize,
        total,
      );
    }),
  );

  router.get(
    "/:id",
    requirePermission(`${name}.view`, "catalogs.view"),
    asyncHandler(async (req, res) => {
      const row = await delegate(prisma, definition.delegate).findFirst({
        where: {
          id: req.params.id,
          deletedAt: null,
          ...(name === "employees" && isDepartmentHead(req) ? { departmentId: req.auth!.departmentId } : {}),
        },
        include: definition.include,
      });
      if (!row) throw new AppError(404, "NOT_FOUND", "Registro no encontrado");
      return ok(
        res,
        name === "employees"
          ? sanitizeEmployee(row, req.auth!.permissions.includes("employees.personal.view"))
          : row,
      );
    }),
  );

  router.post(
    "/",
    requirePermission(`${name}.create`, "catalogs.manage"),
    validate({ body: schema }),
    asyncHandler(async (req, res) => {
      const row = await prisma.$transaction(async (tx) => {
        await validateCatalogRelations(tx, name, req.body);
        const saved = await delegate(tx as unknown as PrismaClient, definition.delegate).create({
          data: req.body,
        });
        await writeAudit(tx, {
          userId: req.auth!.userId,
          action: "CREATE",
          module: "CATALOGS",
          entity: definition.delegate,
          recordId: saved.id,
          newValues: saved,
          ipAddress: req.ip,
          userAgent: req.header("user-agent"),
        });
        return saved;
      });
      return created(res, row);
    }),
  );

  router.patch(
    "/:id",
    requirePermission(`${name}.edit`, "catalogs.manage"),
    validate({ body: schema.partial() }),
    asyncHandler(async (req, res) => {
      const model = delegate(prisma, definition.delegate);
      const previous = await model.findFirst({ where: { id: req.params.id, deletedAt: null } });
      if (!previous) throw new AppError(404, "NOT_FOUND", "Registro no encontrado");
      if (typeof req.body.active === "boolean" && req.body.active !== previous.active)
        throw new AppError(
          409,
          "USE_STATUS_ENDPOINT",
          req.body.active
            ? "Utilice la acción de activación del catálogo"
            : "Utilice la acción de desactivación del catálogo",
        );
      const row = await prisma.$transaction(async (tx) => {
        await validateCatalogRelations(tx, name, req.body, req.params.id);
        if (
          name === "employees" &&
          req.body.departmentId &&
          req.body.departmentId !== previous.departmentId
        ) {
          const [assigned, managed, pendingDeliveries, pendingTransfers] = await Promise.all([
            tx.asset.count({
              where: {
                responsibleEmployeeId: req.params.id,
                administrativeStatus: { not: "DISPOSED" },
                deletedAt: null,
              },
            }),
            tx.department.count({
              where: { managerId: req.params.id, active: true, deletedAt: null },
            }),
            tx.delivery.count({
              where: { employeeId: req.params.id, status: { in: ["DRAFT", "PENDING"] } },
            }),
            tx.transfer.count({
              where: {
                newEmployeeId: req.params.id,
                status: { in: ["REQUESTED", "AUTHORIZED"] },
              },
            }),
          ]);
          if (assigned || managed || pendingDeliveries || pendingTransfers)
            throw new AppError(
              409,
              "EMPLOYEE_TRANSFER_REQUIRED",
              "Traslade primero sus bienes, operaciones y dependencias bajo responsabilidad",
            );
        }
        if (
          name === "locations" &&
          req.body.warehouseId !== undefined &&
          req.body.warehouseId !== previous.warehouseId
        ) {
          const [assets, supplies] = await Promise.all([
            tx.asset.count({ where: { locationId: req.params.id, deletedAt: null } }),
            tx.supply.count({ where: { locationId: req.params.id, stock: { gt: 0 }, deletedAt: null } }),
          ]);
          if (assets || supplies)
            throw new AppError(
              409,
              "LOCATION_TRANSFER_REQUIRED",
              "Traslade primero los bienes y existencias de la ubicación",
            );
        }
        const saved = await delegate(tx as unknown as PrismaClient, definition.delegate).update({
          where: { id: req.params.id },
          data: req.body,
        });
        if (name === "employees" && req.body.departmentId && req.body.departmentId !== previous.departmentId)
          await tx.user.updateMany({
            where: { employeeId: req.params.id },
            data: { departmentId: req.body.departmentId },
          });
        await writeAudit(tx, {
          userId: req.auth!.userId,
          action: "UPDATE",
          module: "CATALOGS",
          entity: definition.delegate,
          recordId: saved.id,
          previousValues: previous,
          newValues: saved,
          ipAddress: req.ip,
        });
        return saved;
      });
      return ok(res, row);
    }),
  );

  router.delete(
    "/:id",
    requirePermission(`${name}.deactivate`, "catalogs.manage"),
    asyncHandler(async (req, res) => {
      const model = delegate(prisma, definition.delegate);
      const previous = await model.findFirst({ where: { id: req.params.id, deletedAt: null } });
      if (!previous) throw new AppError(404, "NOT_FOUND", "Registro no encontrado");
      if (name === "employees") {
        const [assigned, pendingDeliveries, pendingTransfers, linkedUsers, managedDepartments] =
          await Promise.all([
            prisma.asset.count({
              where: {
                responsibleEmployeeId: req.params.id,
                administrativeStatus: { not: "DISPOSED" },
                deletedAt: null,
              },
            }),
            prisma.delivery.count({
              where: { employeeId: req.params.id, status: { in: ["DRAFT", "PENDING"] } },
            }),
            prisma.transfer.count({
              where: {
                newEmployeeId: req.params.id,
                status: { in: ["REQUESTED", "AUTHORIZED"] },
              },
            }),
            prisma.user.count({
              where: { employeeId: req.params.id, status: "ACTIVE", deletedAt: null },
            }),
            prisma.department.count({
              where: { managerId: req.params.id, active: true, deletedAt: null },
            }),
          ]);
        if (assigned || pendingDeliveries || pendingTransfers || linkedUsers || managedDepartments)
          throw new AppError(
            409,
            "EMPLOYEE_HAS_ASSETS",
            "No se puede desactivar: mantiene bienes, operaciones, un usuario activo o dependencias bajo su responsabilidad",
          );
      }
      if (name === "departments") {
        const [assets, employees, users, operations] = await Promise.all([
          prisma.asset.count({
            where: {
              departmentId: req.params.id,
              administrativeStatus: { not: "DISPOSED" },
              deletedAt: null,
            },
          }),
          prisma.employee.count({ where: { departmentId: req.params.id, active: true, deletedAt: null } }),
          prisma.user.count({
            where: { departmentId: req.params.id, status: "ACTIVE", deletedAt: null },
          }),
          prisma.delivery.count({
            where: { departmentId: req.params.id, status: { in: ["DRAFT", "PENDING"] } },
          }),
        ]);
        if (assets || employees || users || operations)
          throw new AppError(
            409,
            "DEPARTMENT_IN_USE",
            "No se puede desactivar: conserva bienes, personas, usuarios u operaciones abiertas",
          );
      }
      if (name === "warehouses" || name === "locations") {
        const scope = name === "warehouses" ? { warehouseId: req.params.id } : { locationId: req.params.id };
        const [assets, supplies, operations] = await Promise.all([
          prisma.asset.count({
            where: { ...scope, administrativeStatus: { not: "DISPOSED" }, deletedAt: null },
          }),
          prisma.supply.count({ where: { ...scope, stock: { gt: 0 }, deletedAt: null } }),
          name === "warehouses"
            ? prisma.inventoryEntry.count({
                where: { warehouseId: req.params.id, status: "DRAFT" },
              })
            : prisma.transfer.count({
                where: {
                  destinationLocationId: req.params.id,
                  status: { in: ["REQUESTED", "AUTHORIZED"] },
                },
              }),
        ]);
        const related =
          name === "warehouses"
            ? await prisma.location.count({
                where: { warehouseId: req.params.id, active: true, deletedAt: null },
              })
            : await prisma.delivery.count({
                where: {
                  destinationLocationId: req.params.id,
                  status: { in: ["DRAFT", "PENDING"] },
                },
              });
        if (assets || supplies || operations || related)
          throw new AppError(
            409,
            "STORAGE_IN_USE",
            `No se puede desactivar: contiene ${assets} bien(es) y ${supplies} suministro(s) con existencia`,
          );
      }
      if (name === "suppliers") {
        const [openPurchases, openMaintenance] = await Promise.all([
          prisma.purchase.count({
            where: { supplierId: req.params.id, status: { notIn: ["ENTERED", "CANCELLED"] } },
          }),
          prisma.maintenanceRecord.count({
            where: {
              supplierId: req.params.id,
              status: { in: ["REQUESTED", "AUTHORIZED", "IN_PROGRESS"] },
            },
          }),
        ]);
        if (openPurchases || openMaintenance)
          throw new AppError(
            409,
            "SUPPLIER_HAS_OPEN_PURCHASES",
            "No se puede desactivar: posee adquisiciones o mantenimientos abiertos",
          );
      }
      await prisma.$transaction(async (tx) => {
        const saved = await delegate(tx as unknown as PrismaClient, definition.delegate).update({
          where: { id: req.params.id },
          data: { active: false, deletedAt: new Date() },
        });
        await writeAudit(tx, {
          userId: req.auth!.userId,
          action: "DEACTIVATE",
          module: "CATALOGS",
          entity: definition.delegate,
          recordId: req.params.id,
          previousValues: previous,
          newValues: saved,
          ipAddress: req.ip,
        });
      });
      return ok(res, { message: "Registro desactivado; su historial se conserva" });
    }),
  );

  router.post(
    "/:id/activate",
    requirePermission(`${name}.edit`, "catalogs.manage"),
    asyncHandler(async (req, res) => {
      const model = delegate(prisma, definition.delegate);
      const previous = await model.findUnique({ where: { id: req.params.id } });
      if (!previous) throw new AppError(404, "NOT_FOUND", "Registro no encontrado");
      const row = await prisma.$transaction(async (tx) => {
        await validateCatalogRelations(tx, name, previous, req.params.id);
        const saved = await delegate(tx as unknown as PrismaClient, definition.delegate).update({
          where: { id: req.params.id },
          data: { active: true, deletedAt: null },
        });
        await writeAudit(tx, {
          userId: req.auth!.userId,
          action: "ACTIVATE",
          module: "CATALOGS",
          entity: definition.delegate,
          recordId: req.params.id,
          previousValues: previous,
          newValues: saved,
          ipAddress: req.ip,
        });
        return saved;
      });
      return ok(res, row);
    }),
  );

  catalogRouter.use(`/${name}`, router);
}
