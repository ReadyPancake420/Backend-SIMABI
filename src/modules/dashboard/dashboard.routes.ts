import { Router } from "express";
import { prisma } from "../../config/prisma.js";
import { isDepartmentHead, requirePermission } from "../../middlewares/auth.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { ok } from "../../utils/response.js";

export const dashboardRouter = Router();

dashboardRouter.get(
  "/",
  requirePermission("dashboard.view"),
  asyncHandler(async (req, res) => {
    const now = new Date();
    const purchaseHistoryStart = new Date(now);
    purchaseHistoryStart.setMonth(purchaseHistoryStart.getMonth() - 24);
    const departmentId = isDepartmentHead(req) ? req.auth!.departmentId : null;
    const assetScope = { deletedAt: null, ...(departmentId ? { departmentId } : {}) };
    const canViewPurchases = req.auth!.permissions.includes("purchases.view");
    const canViewAudit = req.auth!.permissions.includes("audit.view");
    const [
      totalAssets,
      availableAssets,
      assignedAssets,
      maintenanceAssets,
      damagedAssets,
      disposedAssets,
      assetValue,
      registeredPurchases,
      pendingPurchases,
      overdueLoans,
      recentMovements,
      recentDeliveries,
      recentActivity,
      lowStockCount,
      lowStockRows,
      supplyTotals,
      categoryGroups,
      departmentGroups,
      statusGroups,
      purchaseSeries,
    ] = await Promise.all([
      prisma.asset.count({ where: assetScope }),
      prisma.asset.count({ where: { ...assetScope, administrativeStatus: "AVAILABLE" } }),
      prisma.asset.count({ where: { ...assetScope, administrativeStatus: "ASSIGNED" } }),
      prisma.asset.count({ where: { ...assetScope, administrativeStatus: "IN_MAINTENANCE" } }),
      prisma.asset.count({ where: { ...assetScope, administrativeStatus: "DAMAGED" } }),
      prisma.asset.count({ where: { ...assetScope, administrativeStatus: "DISPOSED" } }),
      prisma.asset.aggregate({
        where: { ...assetScope, administrativeStatus: { not: "DISPOSED" } },
        _sum: { acquisitionValue: true },
      }),
      canViewPurchases ? prisma.purchase.count({ where: { status: { not: "CANCELLED" } } }) : 0,
      canViewPurchases
        ? prisma.purchase.count({
            where: { status: { in: ["REGISTERED", "CONFIRMED", "PARTIALLY_ENTERED"] } },
          })
        : 0,
      prisma.loan.count({
        where: {
          OR: [{ status: "OVERDUE" }, { status: "ACTIVE", dueAt: { lt: now } }],
          ...(departmentId ? { departmentId } : {}),
        },
      }),
      prisma.inventoryMovement.findMany({
        where: departmentId
          ? { OR: [{ originDepartmentId: departmentId }, { destinationDepartmentId: departmentId }] }
          : {},
        take: 10,
        include: {
          asset: true,
          supply: true,
          performedBy: { select: { id: true, firstName: true, lastName: true } },
        },
        orderBy: { occurredAt: "desc" },
      }),
      prisma.delivery.findMany({
        where: departmentId ? { departmentId } : {},
        take: 8,
        include: { department: true, employee: true },
        orderBy: { createdAt: "desc" },
      }),
      canViewAudit
        ? prisma.auditLog.findMany({
            take: 10,
            include: { user: { select: { id: true, username: true, firstName: true, lastName: true } } },
            orderBy: { createdAt: "desc" },
          })
        : [],
      prisma.supply.count({
        where: {
          active: true,
          deletedAt: null,
          ...(departmentId ? { departmentId } : {}),
          stock: { lte: prisma.supply.fields.minimumStock },
        },
      }),
      prisma.supply.findMany({
        where: {
          active: true,
          deletedAt: null,
          ...(departmentId ? { departmentId } : {}),
          stock: { lte: prisma.supply.fields.minimumStock },
        },
        include: { unit: true, warehouse: true },
        orderBy: { stock: "asc" },
        take: 10,
      }),
      prisma.supply.aggregate({
        where: { active: true, deletedAt: null, ...(departmentId ? { departmentId } : {}) },
        _sum: { stock: true },
      }),
      prisma.asset.groupBy({ by: ["categoryId"], where: assetScope, _count: true }),
      prisma.asset.groupBy({
        by: ["departmentId"],
        where: {
          deletedAt: null,
          departmentId: departmentId ? departmentId : { not: null },
        },
        _count: true,
      }),
      prisma.asset.groupBy({ by: ["administrativeStatus"], where: assetScope, _count: true }),
      canViewPurchases
        ? prisma.purchase.findMany({
            where: { status: { not: "CANCELLED" }, purchaseDate: { gte: purchaseHistoryStart } },
            select: { purchaseDate: true, total: true },
            orderBy: { purchaseDate: "asc" },
          })
        : [],
    ]);
    const [categories, departments] = await Promise.all([
      prisma.category.findMany({
        where: { id: { in: categoryGroups.map((row) => row.categoryId) } },
        select: { id: true, name: true },
      }),
      prisma.department.findMany({
        where: {
          id: { in: departmentGroups.flatMap((row) => (row.departmentId ? [row.departmentId] : [])) },
        },
        select: { id: true, name: true },
      }),
    ]);
    return ok(res, {
      indicators: {
        totalAssets,
        availableAssets,
        assignedAssets,
        maintenanceAssets,
        damagedAssets,
        disposedAssets,
        inventoryValue: Number(assetValue._sum.acquisitionValue ?? 0),
        registeredPurchases,
        pendingPurchases,
        overdueLoans,
        lowStock: lowStockCount,
        availableSupplyQuantity: Number(supplyTotals._sum.stock ?? 0),
      },
      recentMovements,
      recentDeliveries,
      recentActivity,
      alerts: { lowStock: lowStockRows },
      distributions: {
        categories: categoryGroups.map((row) => ({
          categoryId: row.categoryId,
          name: categories.find((category) => category.id === row.categoryId)?.name ?? "Sin categoría",
          total: row._count,
        })),
        departments: departmentGroups.map((row) => ({
          departmentId: row.departmentId,
          name:
            departments.find((department) => department.id === row.departmentId)?.name ?? "Sin dependencia",
          total: row._count,
        })),
        assetStatuses: statusGroups.map((row) => ({ status: row.administrativeStatus, total: row._count })),
        purchasesByMonth: Object.values(
          purchaseSeries.reduce<Record<string, { month: string; purchases: number; value: number }>>(
            (accumulator, row) => {
              const month = row.purchaseDate.toISOString().slice(0, 7);
              const current = accumulator[month] ?? { month, purchases: 0, value: 0 };
              current.purchases += 1;
              current.value += Number(row.total);
              accumulator[month] = current;
              return accumulator;
            },
            {},
          ),
        ),
      },
    });
  }),
);
