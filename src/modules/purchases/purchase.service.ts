import { Prisma, type PurchaseStatus } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { writeAudit } from "../../services/audit.service.js";
import { AppError } from "../../utils/app-error.js";
import { nextCode } from "../../utils/sequence.js";
import { purchaseMachine } from "../../utils/state-machine.js";

interface DetailInput {
  sku: string;
  name: string;
  description?: string | null;
  itemKind: "ASSET" | "SUPPLY";
  categoryId: string;
  brandId?: string | null;
  unitId: string;
  quantity: number;
  unitPrice: number;
  taxRate: number;
  observations?: string | null;
}

interface PurchaseInput {
  supplierId: string;
  invoiceNumber: string;
  invoiceSeries: string;
  invoiceDate: Date;
  npg: string;
  purchaseDate: Date;
  description?: string | null;
  observations?: string | null;
  fundingSource?: string | null;
  details: DetailInput[];
}

const monetary = (details: DetailInput[]) => {
  let subtotal = new Prisma.Decimal(0);
  let taxTotal = new Prisma.Decimal(0);
  const rows = details.map((line) => {
    const base = new Prisma.Decimal(line.quantity).mul(line.unitPrice).toDecimalPlaces(2);
    subtotal = subtotal.add(base);
    taxTotal = taxTotal.add(base.mul(line.taxRate).toDecimalPlaces(2));
    return {
      ...line,
      quantity: new Prisma.Decimal(line.quantity),
      unitPrice: new Prisma.Decimal(line.unitPrice),
      taxRate: new Prisma.Decimal(line.taxRate),
      subtotal: base,
    };
  });
  return { rows, subtotal, taxTotal, total: subtotal.add(taxTotal) };
};

const headerOf = (input: PurchaseInput) => ({
  supplierId: input.supplierId,
  invoiceNumber: input.invoiceNumber,
  invoiceSeries: input.invoiceSeries,
  invoiceDate: input.invoiceDate,
  npg: input.npg,
  purchaseDate: input.purchaseDate,
  description: input.description,
  observations: input.observations,
  fundingSource: input.fundingSource,
});

const validateReferences = async (tx: Prisma.TransactionClient, input: PurchaseInput) => {
  const categoryIds = [...new Set(input.details.map((detail) => detail.categoryId))];
  const unitIds = [...new Set(input.details.map((detail) => detail.unitId))];
  const brandIds = [...new Set(input.details.flatMap((detail) => (detail.brandId ? [detail.brandId] : [])))];
  const [supplier, categories, units, brands] = await Promise.all([
    tx.supplier.findFirst({ where: { id: input.supplierId, active: true, deletedAt: null } }),
    tx.category.count({ where: { id: { in: categoryIds }, active: true, deletedAt: null } }),
    tx.unit.count({ where: { id: { in: unitIds }, active: true, deletedAt: null } }),
    tx.brand.count({ where: { id: { in: brandIds }, active: true, deletedAt: null } }),
  ]);
  if (!supplier) throw new AppError(422, "INVALID_SUPPLIER", "El proveedor no está activo");
  if (categories !== categoryIds.length)
    throw new AppError(422, "INVALID_CATEGORY", "Una o más categorías no están activas");
  if (units !== unitIds.length)
    throw new AppError(422, "INVALID_UNIT", "Una o más unidades de medida no están activas");
  if (brands !== brandIds.length)
    throw new AppError(422, "INVALID_BRAND", "Una o más marcas no están activas");
};

const include = {
  supplier: true,
  createdBy: { select: { id: true, firstName: true, lastName: true, username: true } },
  confirmedBy: { select: { id: true, firstName: true, lastName: true } },
  details: { include: { category: true, brand: true, unit: true }, orderBy: { createdAt: "asc" as const } },
  entries: { include: { details: true }, orderBy: { receivedAt: "desc" as const } },
} as const;

export const createPurchase = (input: PurchaseInput, actor: { userId: string; ip?: string }) =>
  prisma.$transaction(
    async (tx) => {
      await validateReferences(tx, input);
      const duplicate = await tx.purchase.findFirst({
        where: {
          OR: [
            { npg: input.npg },
            {
              supplierId: input.supplierId,
              invoiceNumber: input.invoiceNumber,
              invoiceSeries: input.invoiceSeries,
            },
          ],
        },
      });
      if (duplicate)
        throw new AppError(
          409,
          "DUPLICATE_PURCHASE",
          duplicate.npg === input.npg
            ? "El número NPG ya está registrado"
            : "La factura ya existe para este proveedor",
        );
      const { rows, subtotal, taxTotal, total } = monetary(input.details);
      const code = await nextCode(tx, "ADQ");
      const header = headerOf(input);
      const saved = await tx.purchase.create({
        data: {
          ...header,
          code,
          subtotal,
          taxTotal,
          total,
          createdById: actor.userId,
          details: { create: rows },
        },
        include,
      });
      await writeAudit(tx, {
        userId: actor.userId,
        action: "CREATE",
        module: "PURCHASES",
        entity: "Purchase",
        recordId: saved.id,
        newValues: saved,
        ipAddress: actor.ip,
      });
      return saved;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );

export const updatePurchase = async (
  id: string,
  input: PurchaseInput & { version: number },
  actor: { userId: string; ip?: string },
) =>
  prisma.$transaction(
    async (tx) => {
      const previous = await tx.purchase.findUnique({ where: { id }, include });
      if (!previous) throw new AppError(404, "NOT_FOUND", "Adquisición no encontrada");
      if (!["DRAFT", "REGISTERED"].includes(previous.status))
        throw new AppError(
          409,
          "PURCHASE_LOCKED",
          "Solo se pueden editar adquisiciones en borrador o registradas",
        );
      if (previous.version !== input.version)
        throw new AppError(
          409,
          "STALE_VERSION",
          "El registro cambió; actualice la pantalla antes de guardar",
        );
      await validateReferences(tx, input);
      const duplicate = await tx.purchase.findFirst({
        where: {
          id: { not: id },
          OR: [
            { npg: input.npg },
            {
              supplierId: input.supplierId,
              invoiceNumber: input.invoiceNumber,
              invoiceSeries: input.invoiceSeries,
            },
          ],
        },
      });
      if (duplicate) throw new AppError(409, "DUPLICATE_PURCHASE", "NPG o factura ya registrados");
      const { rows, subtotal, taxTotal, total } = monetary(input.details);
      const header = headerOf(input);
      const { version } = input;
      await tx.purchaseDetail.deleteMany({ where: { purchaseId: id } });
      const saved = await tx.purchase.update({
        where: { id, version },
        data: { ...header, subtotal, taxTotal, total, version: { increment: 1 }, details: { create: rows } },
        include,
      });
      await writeAudit(tx, {
        userId: actor.userId,
        action: "UPDATE",
        module: "PURCHASES",
        entity: "Purchase",
        recordId: id,
        previousValues: previous,
        newValues: saved,
        ipAddress: actor.ip,
      });
      return saved;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );

export const movePurchase = async (id: string, to: PurchaseStatus, userId: string, reason?: string) =>
  prisma.$transaction(async (tx) => {
    const previous = await tx.purchase.findUnique({ where: { id }, include });
    if (!previous) throw new AppError(404, "NOT_FOUND", "Adquisición no encontrada");
    purchaseMachine.assert(previous.status, to, "la adquisición");
    if (to === "CONFIRMED" && previous.details.length === 0)
      throw new AppError(409, "EMPTY_PURCHASE", "No se puede confirmar una adquisición sin productos");
    if (to === "CANCELLED" && !reason)
      throw new AppError(422, "CANCELLATION_REASON_REQUIRED", "Debe indicar el motivo de anulación");
    if (to === "CANCELLED" && previous.entries.some((entry) => entry.status === "CONFIRMED"))
      throw new AppError(
        409,
        "PURCHASE_HAS_ENTRIES",
        "No se puede anular una adquisición con ingresos confirmados",
      );
    const saved = await tx.purchase.update({
      where: { id },
      data: {
        status: to,
        version: { increment: 1 },
        ...(to === "CONFIRMED" ? { confirmedById: userId, confirmedAt: new Date() } : {}),
        ...(to === "CANCELLED"
          ? { cancelledById: userId, cancelledAt: new Date(), cancellationReason: reason }
          : {}),
      },
      include,
    });
    await writeAudit(tx, {
      userId,
      action: to === "CANCELLED" ? "CANCEL" : to,
      module: "PURCHASES",
      entity: "Purchase",
      recordId: id,
      previousValues: previous,
      newValues: saved,
      reason,
    });
    return saved;
  });

export const purchaseInclude = include;
