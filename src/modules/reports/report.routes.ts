import ExcelJS from "exceljs";
import { Router } from "express";
import PDFDocument from "pdfkit";
import { z } from "zod";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { isDepartmentHead, requirePermission } from "../../middlewares/auth.js";
import { validate } from "../../middlewares/validate.js";
import { AppError } from "../../utils/app-error.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { ok } from "../../utils/response.js";

const types = z.enum([
  "inventory",
  "stock",
  "purchases",
  "deliveries",
  "returns",
  "supplier-returns",
  "transfers",
  "loans",
  "overdue-loans",
  "maintenance",
  "disposals",
  "movements",
  "physical-inventories",
  "user-activity",
]);
const querySchema = z
  .object({
    format: z.enum(["json", "xlsx", "pdf"]).default("json"),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    status: z.string().max(50).optional(),
    search: z.string().max(100).optional(),
    departmentId: z.string().uuid().optional(),
    employeeId: z.string().uuid().optional(),
    supplierId: z.string().uuid().optional(),
    categoryId: z.string().uuid().optional(),
    warehouseId: z.string().uuid().optional(),
    locationId: z.string().uuid().optional(),
    userId: z.string().uuid().optional(),
    movementType: z
      .enum([
        "ENTRY",
        "EXIT",
        "DELIVERY",
        "RETURN",
        "TRANSFER",
        "LOAN",
        "LOAN_RETURN",
        "MAINTENANCE_OUT",
        "MAINTENANCE_RETURN",
        "DISPOSAL",
        "ADJUSTMENT",
        "RESERVATION",
      ])
      .optional(),
    limit: z.coerce.number().int().positive().max(10000).default(5000),
  })
  .refine((query) => !query.from || !query.to || query.from <= query.to, {
    path: ["to"],
    message: "La fecha final debe ser igual o posterior a la inicial",
  });

const validStatuses: Partial<Record<z.infer<typeof types>, readonly string[]>> = {
  inventory: [
    "AVAILABLE",
    "RESERVED",
    "ASSIGNED",
    "LOANED",
    "IN_TRANSFER",
    "IN_REVIEW",
    "IN_MAINTENANCE",
    "DAMAGED",
    "LOST",
    "STOLEN",
    "DISPOSAL_PENDING",
    "DISPOSED",
  ],
  purchases: ["DRAFT", "REGISTERED", "CONFIRMED", "PARTIALLY_ENTERED", "ENTERED", "CANCELLED"],
  deliveries: ["DRAFT", "PENDING", "DELIVERED", "RECEIVED", "PARTIALLY_RETURNED", "RETURNED", "CANCELLED"],
  "supplier-returns": ["REGISTERED", "CANCELLED"],
  transfers: ["REQUESTED", "AUTHORIZED", "COMPLETED", "REJECTED", "CANCELLED"],
  loans: ["ACTIVE", "OVERDUE", "RETURNED", "CANCELLED"],
  maintenance: ["REQUESTED", "AUTHORIZED", "IN_PROGRESS", "COMPLETED", "CANCELLED"],
  disposals: ["REQUESTED", "UNDER_REVIEW", "AUTHORIZED", "REJECTED", "COMPLETED"],
  "physical-inventories": ["DRAFT", "IN_PROGRESS", "PENDING_AUTHORIZATION", "CLOSED", "CANCELLED"],
};

type FlatRow = Record<string, string | number | boolean | null>;
const value = (input: unknown): string | number | boolean | null =>
  input == null
    ? null
    : input instanceof Date
      ? input.toLocaleString("es-GT", { timeZone: env.TIMEZONE })
      : typeof input === "object" && "toString" in input
        ? String(input)
        : typeof input === "string" || typeof input === "number" || typeof input === "boolean"
          ? input
          : JSON.stringify(input);

const dataFor = async (
  type: z.infer<typeof types>,
  query: z.infer<typeof querySchema>,
): Promise<FlatRow[]> => {
  const dates = (field: string) =>
    query.from || query.to
      ? { [field]: { ...(query.from ? { gte: query.from } : {}), ...(query.to ? { lte: query.to } : {}) } }
      : {};
  switch (type) {
    case "inventory":
      return (
        await prisma.asset.findMany({
          where: {
            deletedAt: null,
            ...(query.status ? { administrativeStatus: query.status as never } : {}),
            ...(query.departmentId ? { departmentId: query.departmentId } : {}),
            ...(query.employeeId ? { responsibleEmployeeId: query.employeeId } : {}),
            ...(query.categoryId ? { categoryId: query.categoryId } : {}),
            ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}),
            ...(query.locationId ? { locationId: query.locationId } : {}),
            ...(query.search
              ? {
                  OR: [
                    { inventoryCode: { contains: query.search, mode: "insensitive" as const } },
                    { name: { contains: query.search, mode: "insensitive" as const } },
                    { serialNumber: { contains: query.search, mode: "insensitive" as const } },
                  ],
                }
              : {}),
          },
          include: {
            category: true,
            brand: true,
            warehouse: true,
            location: true,
            department: true,
            responsibleEmployee: true,
          },
          take: query.limit,
          orderBy: { inventoryCode: "asc" },
        })
      ).map((row) => ({
        Código: row.inventoryCode,
        Bien: row.name,
        Serie: row.serialNumber,
        Categoría: row.category.name,
        Marca: row.brand?.name ?? null,
        Estado: row.administrativeStatus,
        Condición: row.physicalCondition,
        Bodega: row.warehouse.name,
        Ubicación: row.location.name,
        Dependencia: row.department?.name ?? null,
        Responsable: row.responsibleEmployee
          ? `${row.responsibleEmployee.firstName} ${row.responsibleEmployee.lastName}`
          : null,
        Valor: Number(row.acquisitionValue),
      }));
    case "stock":
      return (
        await prisma.supply.findMany({
          where: {
            deletedAt: null,
            active: true,
            ...(query.categoryId ? { categoryId: query.categoryId } : {}),
            ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}),
            ...(query.locationId ? { locationId: query.locationId } : {}),
            ...(query.departmentId ? { departmentId: query.departmentId } : {}),
            ...(query.search
              ? {
                  OR: [
                    { code: { contains: query.search, mode: "insensitive" as const } },
                    { name: { contains: query.search, mode: "insensitive" as const } },
                  ],
                }
              : {}),
          },
          include: { category: true, unit: true, warehouse: true, location: true },
          take: query.limit,
          orderBy: { name: "asc" },
        })
      ).map((row) => ({
        Código: row.code,
        Producto: row.name,
        Categoría: row.category.name,
        Existencia: Number(row.stock),
        Mínimo: Number(row.minimumStock),
        Unidad: row.unit.symbol,
        Bodega: row.warehouse.name,
        Ubicación: row.location.name,
        Alerta: row.stock.lessThanOrEqualTo(row.minimumStock),
      }));
    case "purchases":
      return (
        await prisma.purchase.findMany({
          where: {
            ...dates("purchaseDate"),
            ...(query.status ? { status: query.status as never } : {}),
            ...(query.supplierId ? { supplierId: query.supplierId } : {}),
            ...(query.search
              ? {
                  OR: [
                    { code: { contains: query.search, mode: "insensitive" as const } },
                    { npg: { contains: query.search, mode: "insensitive" as const } },
                    { invoiceNumber: { contains: query.search, mode: "insensitive" as const } },
                  ],
                }
              : {}),
          },
          include: { supplier: true },
          take: query.limit,
          orderBy: { purchaseDate: "desc" },
        })
      ).map((row) => ({
        Código: row.code,
        NPG: row.npg,
        Factura: [row.invoiceSeries, row.invoiceNumber].filter(Boolean).join("-"),
        Proveedor: row.supplier.tradeName,
        Fecha: value(row.purchaseDate),
        Subtotal: Number(row.subtotal),
        Impuestos: Number(row.taxTotal),
        Total: Number(row.total),
        Estado: row.status,
      }));
    case "deliveries":
      return (
        await prisma.delivery.findMany({
          where: {
            ...dates("deliveredAt"),
            ...(query.status ? { status: query.status as never } : {}),
            ...(query.departmentId ? { departmentId: query.departmentId } : {}),
            ...(query.employeeId ? { employeeId: query.employeeId } : {}),
          },
          include: { department: true, employee: true, _count: { select: { items: true } } },
          take: query.limit,
          orderBy: { deliveredAt: "desc" },
        })
      ).map((row) => ({
        Código: row.code,
        Fecha: value(row.deliveredAt),
        Dependencia: row.department.name,
        Empleado: row.employee ? `${row.employee.firstName} ${row.employee.lastName}` : null,
        Receptor: row.recipientName,
        Items: row._count.items,
        Estado: row.status,
      }));
    case "returns":
      return (
        await prisma.returnRecord.findMany({
          where: {
            ...dates("returnedAt"),
            ...(query.departmentId ? { departmentId: query.departmentId } : {}),
            ...(query.employeeId ? { employeeId: query.employeeId } : {}),
          },
          include: { asset: true, supply: true, department: true },
          take: query.limit,
          orderBy: { returnedAt: "desc" },
        })
      ).map((row) => ({
        Código: row.code,
        Fecha: value(row.returnedAt),
        Producto: row.asset?.name ?? row.supply?.name ?? "",
        Cantidad: Number(row.quantity),
        Dependencia: row.department.name,
        Destino: row.destination,
        Motivo: row.reason,
        Condición: row.physicalCondition,
      }));
    case "supplier-returns":
      return (
        await prisma.supplierReturn.findMany({
          where: {
            ...dates("returnedAt"),
            ...(query.status ? { status: query.status as never } : {}),
            ...(query.supplierId ? { purchase: { supplierId: query.supplierId } } : {}),
          },
          include: { purchase: { include: { supplier: true } }, purchaseDetail: true },
          take: query.limit,
          orderBy: { returnedAt: "desc" },
        })
      ).map((row) => ({
        Código: row.code,
        Fecha: value(row.returnedAt),
        Adquisición: row.purchase.code,
        Proveedor: row.purchase.supplier.tradeName,
        Producto: row.purchaseDetail.name,
        Cantidad: Number(row.quantity),
        Motivo: row.reason,
        Estado: row.status,
      }));
    case "transfers":
      return (
        await prisma.transfer.findMany({
          where: {
            ...dates("requestedAt"),
            ...(query.status ? { status: query.status as never } : {}),
            ...(query.departmentId
              ? {
                  OR: [
                    { originDepartmentId: query.departmentId },
                    { destinationDepartmentId: query.departmentId },
                  ],
                }
              : {}),
          },
          include: {
            asset: true,
            originDepartment: true,
            destinationDepartment: true,
            originLocation: true,
            destinationLocation: true,
          },
          take: query.limit,
          orderBy: { requestedAt: "desc" },
        })
      ).map((row) => ({
        Código: row.code,
        Bien: row.asset.inventoryCode,
        Origen: `${row.originDepartment?.name ?? ""} / ${row.originLocation.name}`,
        Destino: `${row.destinationDepartment?.name ?? ""} / ${row.destinationLocation.name}`,
        Motivo: row.reason,
        Estado: row.status,
        Fecha: value(row.requestedAt),
      }));
    case "loans":
    case "overdue-loans":
      return (
        await prisma.loan.findMany({
          where: {
            ...dates("deliveredAt"),
            ...(type === "overdue-loans"
              ? {
                  OR: [
                    { status: "OVERDUE" as const },
                    { status: "ACTIVE" as const, dueAt: { lt: new Date() } },
                  ],
                }
              : query.status
                ? { status: query.status as never }
                : {}),
            ...(query.employeeId ? { employeeId: query.employeeId } : {}),
            ...(query.departmentId ? { departmentId: query.departmentId } : {}),
          },
          include: { asset: true, employee: true },
          take: query.limit,
          orderBy: { dueAt: "asc" },
        })
      ).map((row) => ({
        Código: row.code,
        Bien: row.asset.inventoryCode,
        Empleado: `${row.employee.firstName} ${row.employee.lastName}`,
        Entrega: value(row.deliveredAt),
        DevoluciónPrevista: value(row.dueAt),
        Devolución: value(row.returnedAt),
        Estado: row.status,
        Incidencia: row.incident,
      }));
    case "maintenance":
      return (
        await prisma.maintenanceRecord.findMany({
          where: {
            ...dates("sentAt"),
            ...(query.status ? { status: query.status as never } : {}),
            ...(query.departmentId ? { departmentId: query.departmentId } : {}),
          },
          include: { asset: true, supplier: true },
          take: query.limit,
          orderBy: { sentAt: "desc" },
        })
      ).map((row) => ({
        Código: row.code,
        Bien: row.asset.inventoryCode,
        Tipo: row.type,
        Falla: row.failure,
        Proveedor: row.supplier?.tradeName ?? row.technician,
        Salida: value(row.sentAt),
        Retorno: value(row.returnedAt),
        Costo: Number(row.finalCost ?? row.estimatedCost),
        Estado: row.status,
      }));
    case "disposals":
      return (
        await prisma.disposal.findMany({
          where: {
            ...dates("requestedAt"),
            ...(query.status ? { status: query.status as never } : {}),
            ...(query.departmentId ? { departmentId: query.departmentId } : {}),
          },
          include: { asset: true },
          take: query.limit,
          orderBy: { requestedAt: "desc" },
        })
      ).map((row) => ({
        Código: row.code,
        Bien: row.asset.inventoryCode,
        Motivo: row.reason,
        Descripción: row.description,
        Fecha: value(row.requestedAt),
        Estado: row.status,
        Resolución: row.resolution,
      }));
    case "movements":
      return (
        await prisma.inventoryMovement.findMany({
          where: {
            ...dates("occurredAt"),
            ...(query.movementType || query.status
              ? { type: (query.movementType ?? query.status) as never }
              : {}),
            ...(query.userId ? { performedById: query.userId } : {}),
            ...(query.departmentId
              ? {
                  OR: [
                    { originDepartmentId: query.departmentId },
                    { destinationDepartmentId: query.departmentId },
                  ],
                }
              : {}),
          },
          include: { asset: true, supply: true, performedBy: true },
          take: query.limit,
          orderBy: { occurredAt: "desc" },
        })
      ).map((row) => ({
        Fecha: value(row.occurredAt),
        Tipo: row.type,
        Código: row.asset?.inventoryCode ?? row.supply?.code ?? "",
        Producto: row.asset?.name ?? row.supply?.name ?? "",
        Cantidad: Number(row.quantity),
        SaldoAnterior: value(row.previousBalance),
        SaldoNuevo: value(row.newBalance),
        Origen: row.origin,
        Destino: row.destination,
        Motivo: row.reason,
        Usuario: row.performedBy.username,
      }));
    case "physical-inventories":
      return (
        await prisma.physicalInventory.findMany({
          where: {
            ...dates("scheduledAt"),
            ...(query.status ? { status: query.status as never } : {}),
            ...(query.departmentId ? { departmentId: query.departmentId } : {}),
          },
          include: { warehouse: true, department: true, location: true, items: true },
          take: query.limit,
          orderBy: { scheduledAt: "desc" },
        })
      ).map((row) => ({
        Código: row.code,
        Fecha: value(row.scheduledAt),
        Bodega: row.warehouse?.name ?? null,
        Dependencia: row.department?.name ?? null,
        Ubicación: row.location?.name ?? null,
        Estado: row.status,
        Items: row.items.length,
        Diferencias: row.items.filter((item) => !item.countedQuantity.equals(item.expectedQuantity)).length,
      }));
    case "user-activity":
      return (
        await prisma.auditLog.findMany({
          where: { ...dates("createdAt"), ...(query.userId ? { userId: query.userId } : {}) },
          include: { user: true },
          orderBy: { createdAt: "desc" },
          take: query.limit,
        })
      ).map((row) => ({
        Fecha: value(row.createdAt),
        Usuario: row.user?.username ?? "Sistema",
        Acción: row.action,
        Módulo: row.module,
        Entidad: row.entity,
        Registro: row.recordId,
        Resultado: row.result,
        Motivo: row.reason,
      }));
  }
};

const sendXlsx = async (res: any, type: string, rows: FlatRow[]) => {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "SIMABI";
  const sheet = workbook.addWorksheet("Reporte");
  const keys = Object.keys(rows[0] ?? { Resultado: "" });
  sheet.columns = keys.map((key) => ({
    header: key,
    key,
    width: Math.min(40, Math.max(14, key.length + 3)),
  }));
  sheet.addRows(rows);
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF164E63" } };
  sheet.autoFilter = { from: "A1", to: `${String.fromCharCode(64 + Math.min(keys.length, 26))}1` };
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="simabi-${type}.xlsx"`);
  await workbook.xlsx.write(res);
  res.end();
};

const sendPdf = (
  res: any,
  type: string,
  rows: FlatRow[],
  context: { generatedBy: string; filters: Record<string, unknown> },
) => {
  const doc = new PDFDocument({ size: "A4", margin: 40, bufferPages: true });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="simabi-${type}.pdf"`);
  doc.pipe(res);
  doc.fontSize(16).text(`${env.MUNICIPALITY_NAME} — SIMABI`, { align: "center" });
  doc.fontSize(12).text(`Reporte: ${type}`, { align: "center" }).moveDown();
  doc
    .fontSize(8)
    .text(
      `Generado: ${new Date().toLocaleString("es-GT", { timeZone: env.TIMEZONE })} | Usuario: ${context.generatedBy}`,
    );
  const activeFilters = Object.entries(context.filters)
    .filter(([, filterValue]) => filterValue != null && filterValue !== "" && filterValue !== "pdf")
    .map(([key, filterValue]) => `${key}: ${String(filterValue)}`)
    .join(" | ");
  doc.text(`Filtros: ${activeFilters || "Ninguno"}`).moveDown();
  if (!rows.length) doc.text("No hay datos para los filtros seleccionados.");
  rows.forEach((row, index) => {
    if (doc.y > 730) doc.addPage();
    doc
      .fontSize(9)
      .font("Helvetica-Bold")
      .text(`${index + 1}. ${Object.values(row)[0] ?? ""}`);
    doc
      .font("Helvetica")
      .fontSize(8)
      .text(
        Object.entries(row)
          .slice(1)
          .map(([key, item]) => `${key}: ${item ?? "—"}`)
          .join("  |  "),
      );
    doc.moveDown(0.4);
  });
  const pages = doc.bufferedPageRange();
  for (let index = 0; index < pages.count; index += 1) {
    doc.switchToPage(pages.start + index);
    doc.fontSize(8).text(`Página ${index + 1} de ${pages.count}`, 40, 790, {
      align: "center",
      width: 515,
      lineBreak: false,
    });
  }
  doc.end();
};

export const reportRouter = Router();
reportRouter.get(
  "/:type",
  requirePermission("reports.view"),
  validate({ params: z.object({ type: types }), query: querySchema }),
  asyncHandler(async (req, res) => {
    const reportType = req.params.type as z.infer<typeof types>;
    const effectiveQuery = { ...(req.query as unknown as z.infer<typeof querySchema>) };
    if (effectiveQuery.status) {
      const allowed = validStatuses[reportType];
      if (!allowed?.includes(effectiveQuery.status))
        throw new AppError(422, "INVALID_STATUS", "El estado no corresponde al reporte seleccionado");
    }
    if (isDepartmentHead(req)) {
      const allowedReports = new Set([
        "inventory",
        "stock",
        "deliveries",
        "returns",
        "transfers",
        "loans",
        "overdue-loans",
        "maintenance",
        "disposals",
        "movements",
        "physical-inventories",
      ]);
      if (!allowedReports.has(reportType))
        throw new AppError(403, "DEPARTMENT_SCOPE", "Este reporte requiere alcance municipal");
      effectiveQuery.departmentId = req.auth!.departmentId ?? undefined;
    }
    const rows = await dataFor(reportType, effectiveQuery);
    if (req.query.format === "xlsx") {
      if (!(req.auth!.permissions.includes("*") || req.auth!.permissions.includes("reports.download")))
        throw new AppError(403, "FORBIDDEN", "No tiene permiso para exportar");
      await sendXlsx(res, reportType, rows);
      return;
    }
    if (req.query.format === "pdf") {
      if (!(req.auth!.permissions.includes("*") || req.auth!.permissions.includes("reports.download")))
        throw new AppError(403, "FORBIDDEN", "No tiene permiso para exportar");
      const user = await prisma.user.findUnique({
        where: { id: req.auth!.userId },
        select: { username: true, firstName: true, lastName: true },
      });
      sendPdf(res, reportType, rows, {
        generatedBy: user ? `${user.firstName} ${user.lastName} (${user.username})` : req.auth!.userId,
        filters: effectiveQuery as unknown as Record<string, unknown>,
      });
      return;
    }
    return ok(res, rows, { total: rows.length });
  }),
);
