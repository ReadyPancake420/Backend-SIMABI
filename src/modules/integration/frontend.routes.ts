import { Router } from "express";
import { prisma } from "../../config/prisma.js";
import { isDepartmentHead } from "../../middlewares/auth.js";
import { effectiveLoanStatus } from "../operations/operation.rules.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { ok } from "../../utils/response.js";

export const frontendRouter = Router();

frontendRouter.get(
  "/bootstrap",
  asyncHandler(async (req, res) => {
    const granted = req.auth!.permissions;
    const can = (permission: string) => granted.includes("*") || granted.includes(permission);
    const departmentId = isDepartmentHead(req) ? req.auth!.departmentId : null;
    const assetScope = { deletedAt: null, ...(departmentId ? { departmentId } : {}) };
    const movementScope = departmentId
      ? { OR: [{ originDepartmentId: departmentId }, { destinationDepartmentId: departmentId }] }
      : {};
    const transferScope = departmentId
      ? { OR: [{ originDepartmentId: departmentId }, { destinationDepartmentId: departmentId }] }
      : {};
    const empty = Promise.resolve([]);

    const [
      suppliers,
      departments,
      employeesRaw,
      warehouses,
      locations,
      categories,
      brands,
      units,
      purchases,
      entries,
      assets,
      supplies,
      deliveries,
      transfers,
      loans,
      maintenances,
      disposals,
      physicalInventories,
      movements,
      auditLogs,
      users,
    ] = await Promise.all([
      can("suppliers.view") || can("catalogs.view")
        ? prisma.supplier.findMany({ where: { deletedAt: null }, take: 500, orderBy: { tradeName: "asc" } })
        : empty,
      can("departments.view") || can("catalogs.view")
        ? prisma.department.findMany({ take: 500, orderBy: { name: "asc" } })
        : empty,
      can("employees.view") || can("catalogs.view")
        ? prisma.employee.findMany({
            where: { deletedAt: null, ...(departmentId ? { departmentId } : {}) },
            include: { department: true },
            take: 1000,
            orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
          })
        : empty,
      can("warehouses.view") || can("catalogs.view")
        ? prisma.warehouse.findMany({ take: 500, orderBy: { name: "asc" } })
        : empty,
      can("locations.view") || can("catalogs.view")
        ? prisma.location.findMany({ take: 1000, orderBy: { name: "asc" } })
        : empty,
      can("categories.view") || can("catalogs.view")
        ? prisma.category.findMany({ take: 1000, orderBy: { name: "asc" } })
        : empty,
      can("brands.view") || can("catalogs.view")
        ? prisma.brand.findMany({ take: 1000, orderBy: { name: "asc" } })
        : empty,
      can("units.view") || can("catalogs.view")
        ? prisma.unit.findMany({ take: 500, orderBy: { name: "asc" } })
        : empty,
      can("purchases.view")
        ? prisma.purchase.findMany({
            include: {
              supplier: true,
              details: { include: { category: true, brand: true, unit: true } },
            },
            take: 500,
            orderBy: { createdAt: "desc" },
          })
        : empty,
      can("entries.view")
        ? prisma.inventoryEntry.findMany({
            include: { details: { include: { assetSpecs: true, location: true } }, warehouse: true },
            take: 500,
            orderBy: { receivedAt: "desc" },
          })
        : empty,
      can("inventory.view")
        ? prisma.asset.findMany({
            where: assetScope,
            include: {
              category: true,
              brand: true,
              warehouse: true,
              location: true,
              _count: { select: { maintenances: true } },
            },
            take: 1000,
            orderBy: { inventoryCode: "asc" },
          })
        : empty,
      can("inventory.view")
        ? prisma.supply.findMany({
            where: { deletedAt: null, ...(departmentId ? { departmentId } : {}) },
            include: { category: true, unit: true, warehouse: true, location: true },
            take: 1000,
            orderBy: { code: "asc" },
          })
        : empty,
      can("deliveries.view")
        ? prisma.delivery.findMany({
            where: departmentId ? { departmentId } : {},
            include: { department: true, employee: true, items: true },
            take: 500,
            orderBy: { createdAt: "desc" },
          })
        : empty,
      can("transfers.view")
        ? prisma.transfer.findMany({ where: transferScope, take: 500, orderBy: { requestedAt: "desc" } })
        : empty,
      can("loans.view")
        ? prisma.loan.findMany({
            where: departmentId ? { departmentId } : {},
            take: 500,
            orderBy: { deliveredAt: "desc" },
          })
        : empty,
      can("maintenance.view")
        ? prisma.maintenanceRecord.findMany({
            where: departmentId ? { departmentId } : {},
            include: { supplier: true },
            take: 500,
            orderBy: { createdAt: "desc" },
          })
        : empty,
      can("disposals.view")
        ? prisma.disposal.findMany({
            where: departmentId ? { departmentId } : {},
            include: {
              requestedBy: { select: { id: true, firstName: true, lastName: true } },
              authorizedBy: { select: { id: true, firstName: true, lastName: true } },
              finalizedBy: { select: { id: true, firstName: true, lastName: true } },
            },
            take: 500,
            orderBy: { requestedAt: "desc" },
          })
        : empty,
      can("audits.view")
        ? prisma.physicalInventory.findMany({
            where: departmentId ? { departmentId } : {},
            include: {
              responsible: { select: { id: true, firstName: true, lastName: true } },
              authorizedBy: { select: { id: true, firstName: true, lastName: true } },
              items: true,
            },
            take: 500,
            orderBy: { createdAt: "desc" },
          })
        : empty,
      can("movements.view")
        ? prisma.inventoryMovement.findMany({
            where: movementScope,
            take: 1000,
            orderBy: { occurredAt: "desc" },
          })
        : empty,
      can("audit.view")
        ? prisma.auditLog.findMany({
            include: { user: { select: { username: true, firstName: true, lastName: true } } },
            take: 500,
            orderBy: { createdAt: "desc" },
          })
        : empty,
      can("users.view")
        ? prisma.user.findMany({
            where: { deletedAt: null },
            select: {
              id: true,
              username: true,
              firstName: true,
              lastName: true,
              email: true,
              status: true,
              departmentId: true,
              lastAccessAt: true,
              userRoles: { include: { role: true } },
            },
            take: 500,
            orderBy: { username: "asc" },
          })
        : empty,
    ]);

    const employees = can("employees.personal.view")
      ? employeesRaw
      : employeesRaw.map((row) => {
          const employee: Record<string, unknown> = { ...row };
          delete employee.dpi;
          delete employee.email;
          delete employee.phone;
          return employee;
        });

    const disposalAttachments =
      can("attachments.view") && disposals.length
        ? await prisma.attachment.findMany({
            where: {
              entityType: "Disposal",
              entityId: { in: disposals.map((disposal) => disposal.id) },
              deletedAt: null,
            },
            include: {
              uploadedBy: { select: { id: true, firstName: true, lastName: true } },
            },
            orderBy: { uploadedAt: "desc" },
          })
        : [];

    return ok(res, {
      suppliers,
      departments,
      employees,
      warehouses,
      locations,
      categories,
      brands,
      units,
      purchases,
      entries,
      assets,
      supplies,
      deliveries,
      transfers,
      loans: loans.map((loan) => ({
        ...loan,
        status: effectiveLoanStatus(loan.status, loan.dueAt),
      })),
      maintenances,
      disposals: disposals.map((disposal) => ({
        ...disposal,
        attachments: disposalAttachments.filter(
          (attachment) => attachment.entityId === disposal.id,
        ),
      })),
      physicalInventories,
      movements,
      auditLogs,
      users,
      generatedAt: new Date().toISOString(),
    });
  }),
);
