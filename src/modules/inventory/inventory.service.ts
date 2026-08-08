import { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { writeAudit } from "../../services/audit.service.js";
import { AppError } from "../../utils/app-error.js";
import { nextCode } from "../../utils/sequence.js";

interface EntryInput {
  purchaseId: string;
  warehouseId: string;
  receivedAt: Date;
  observations?: string | null;
  details: Array<{
    purchaseDetailId: string;
    locationId: string;
    acceptedQuantity: number;
    damagedQuantity: number;
    rejectedQuantity: number;
    missingQuantity: number;
    observations?: string | null;
    assetSpecs: Array<{
      serialNumber?: string | null;
      brand?: string | null;
      model?: string | null;
      features?: string | null;
      condition: "NEW" | "GOOD" | "FAIR" | "BAD" | "UNSERVICEABLE";
    }>;
  }>;
}

export const createEntry = (input: EntryInput, userId: string) =>
  prisma.$transaction(
    async (tx) => {
      const purchase = await tx.purchase.findUnique({
        where: { id: input.purchaseId },
        include: { details: true },
      });
      if (!purchase) throw new AppError(404, "NOT_FOUND", "Adquisición no encontrada");
      if (!["CONFIRMED", "PARTIALLY_ENTERED"].includes(purchase.status))
        throw new AppError(
          409,
          "PURCHASE_NOT_RECEIVABLE",
          "La adquisición no está habilitada para recepción",
        );
      const warehouse = await tx.warehouse.findFirst({
        where: { id: input.warehouseId, active: true, deletedAt: null },
      });
      if (!warehouse) throw new AppError(422, "INVALID_WAREHOUSE", "La bodega no existe o está inactiva");
      const locations = await tx.location.findMany({
        where: {
          id: { in: [...new Set(input.details.map((detail) => detail.locationId))] },
          active: true,
          deletedAt: null,
        },
      });
      if (locations.length !== new Set(input.details.map((detail) => detail.locationId)).size)
        throw new AppError(422, "INVALID_LOCATION", "Una ubicación no existe o está inactiva");
      if (locations.some((location) => location.warehouseId !== input.warehouseId))
        throw new AppError(
          422,
          "LOCATION_WAREHOUSE_MISMATCH",
          "Todas las ubicaciones deben pertenecer a la bodega seleccionada",
        );
      const seen = new Set<string>();
      const serials = new Set<string>();
      for (const detail of input.details) {
        if (seen.has(detail.purchaseDetailId))
          throw new AppError(
            422,
            "DUPLICATE_ENTRY_LINE",
            "Un detalle de compra no puede repetirse en la misma recepción",
          );
        seen.add(detail.purchaseDetailId);
        const purchased = purchase.details.find((row) => row.id === detail.purchaseDetailId);
        if (!purchased)
          throw new AppError(422, "INVALID_PURCHASE_DETAIL", "El producto no pertenece a la adquisición");
        const remaining = purchased.quantity.minus(purchased.enteredQuantity);
        const accounted = new Prisma.Decimal(detail.acceptedQuantity)
          .add(detail.damagedQuantity)
          .add(detail.rejectedQuantity);
        if (accounted.greaterThan(remaining))
          throw new AppError(
            409,
            "OVER_RECEIPT",
            `La recepción de ${purchased.name} supera la cantidad pendiente (${remaining.toString()})`,
          );
        if (accounted.add(detail.missingQuantity).greaterThan(remaining))
          throw new AppError(
            409,
            "INVALID_MISSING_QUANTITY",
            `La cantidad faltante de ${purchased.name} supera el saldo pendiente`,
          );
        if (accounted.add(detail.missingQuantity).lessThanOrEqualTo(0))
          throw new AppError(
            422,
            "EMPTY_ENTRY_LINE",
            "Debe registrar cantidad aceptada, dañada, rechazada o faltante",
          );
        if (purchased.itemKind === "ASSET") {
          if (!Number.isInteger(detail.acceptedQuantity))
            throw new AppError(
              422,
              "INVALID_ASSET_QUANTITY",
              "La cantidad aceptada de bienes debe ser entera",
            );
          if (detail.assetSpecs.length !== detail.acceptedQuantity)
            throw new AppError(
              422,
              "ASSET_SPECS_REQUIRED",
              `Debe registrar ${detail.acceptedQuantity} ficha(s) individual(es) para ${purchased.name}`,
            );
          for (const spec of detail.assetSpecs) {
            if (!spec.serialNumber) continue;
            const normalized = spec.serialNumber.toLocaleLowerCase("es-GT");
            if (serials.has(normalized))
              throw new AppError(
                422,
                "DUPLICATE_SERIAL",
                `El número de serie ${spec.serialNumber} está repetido en la recepción`,
              );
            serials.add(normalized);
          }
        } else if (detail.assetSpecs.length)
          throw new AppError(
            422,
            "UNEXPECTED_ASSET_SPECS",
            "Los suministros no utilizan fichas individuales",
          );
      }
      const code = await nextCode(tx, "ING");
      const saved = await tx.inventoryEntry.create({
        data: {
          code,
          purchaseId: input.purchaseId,
          warehouseId: input.warehouseId,
          receivedById: userId,
          receivedAt: input.receivedAt,
          observations: input.observations,
          details: {
            create: input.details.map(({ assetSpecs, ...detail }) => ({
              ...detail,
              assetSpecs: { create: assetSpecs },
            })),
          },
        },
        include: {
          details: { include: { purchaseDetail: true, location: true, assetSpecs: true } },
          purchase: true,
          warehouse: true,
          receivedBy: { select: { id: true, firstName: true, lastName: true } },
        },
      });
      await writeAudit(tx, {
        userId,
        action: "CREATE",
        module: "INVENTORY",
        entity: "InventoryEntry",
        recordId: saved.id,
        newValues: saved,
      });
      return saved;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );

export const confirmEntry = (id: string, userId: string) =>
  prisma.$transaction(
    async (tx) => {
      const entry = await tx.inventoryEntry.findUnique({
        where: { id },
        include: {
          purchase: { include: { details: true } },
          warehouse: true,
          details: { include: { purchaseDetail: true, assetSpecs: true, location: true } },
        },
      });
      if (!entry) throw new AppError(404, "NOT_FOUND", "Ingreso no encontrado");
      if (entry.status !== "DRAFT")
        throw new AppError(409, "ENTRY_ALREADY_PROCESSED", "Este ingreso ya fue confirmado o anulado");

      const createdAssets = [];
      const updatedSupplies = [];
      for (const detail of entry.details) {
        const accepted = detail.acceptedQuantity;
        const remaining = detail.purchaseDetail.quantity.minus(detail.purchaseDetail.enteredQuantity);
        if (accepted.greaterThan(remaining))
          throw new AppError(
            409,
            "OVER_RECEIPT",
            `Otro proceso modificó la cantidad pendiente de ${detail.purchaseDetail.name}`,
          );
        if (detail.purchaseDetail.itemKind === "ASSET") {
          for (const spec of detail.assetSpecs) {
            const inventoryCode = await nextCode(tx, "BIE");
            const asset = await tx.asset.create({
              data: {
                inventoryCode,
                qrCode: `SIMABI:${inventoryCode}`,
                name: detail.purchaseDetail.name,
                description: detail.purchaseDetail.description,
                serialNumber: spec.serialNumber,
                model: spec.model,
                features: spec.features,
                acquisitionValue: detail.purchaseDetail.unitPrice,
                acquisitionDate: entry.purchase.purchaseDate,
                physicalCondition: spec.condition,
                categoryId: detail.purchaseDetail.categoryId,
                brandId: detail.purchaseDetail.brandId,
                purchaseDetailId: detail.purchaseDetailId,
                warehouseId: entry.warehouseId,
                locationId: detail.locationId,
                observations: detail.observations,
              },
            });
            await tx.inventoryMovement.create({
              data: {
                type: "ENTRY",
                assetId: asset.id,
                quantity: 1,
                origin: `Adquisición ${entry.purchase.code}`,
                destination: detail.location.name,
                reason: "Ingreso confirmado por recepción",
                referenceType: "InventoryEntry",
                referenceId: entry.id,
                performedById: userId,
              },
            });
            createdAssets.push(asset);
          }
        } else if (accepted.greaterThan(0)) {
          let supply = await tx.supply.findFirst({
            where: {
              purchaseDetailId: detail.purchaseDetailId,
              warehouseId: entry.warehouseId,
              locationId: detail.locationId,
              deletedAt: null,
            },
          });
          if (!supply) {
            const code = await nextCode(tx, "SUM");
            supply = await tx.supply.create({
              data: {
                code,
                name: detail.purchaseDetail.name,
                description: detail.purchaseDetail.description,
                categoryId: detail.purchaseDetail.categoryId,
                unitId: detail.purchaseDetail.unitId,
                purchaseDetailId: detail.purchaseDetailId,
                warehouseId: entry.warehouseId,
                locationId: detail.locationId,
                stock: accepted,
              },
            });
            await tx.inventoryMovement.create({
              data: {
                type: "ENTRY",
                supplyId: supply.id,
                quantity: accepted,
                previousBalance: 0,
                newBalance: accepted,
                origin: `Adquisición ${entry.purchase.code}`,
                destination: detail.location.name,
                reason: "Ingreso confirmado por recepción",
                referenceType: "InventoryEntry",
                referenceId: entry.id,
                performedById: userId,
              },
            });
          } else {
            const previousBalance = supply.stock;
            supply = await tx.supply.update({
              where: { id: supply.id, version: supply.version },
              data: { stock: { increment: accepted }, version: { increment: 1 } },
            });
            await tx.inventoryMovement.create({
              data: {
                type: "ENTRY",
                supplyId: supply.id,
                quantity: accepted,
                previousBalance,
                newBalance: supply.stock,
                origin: `Adquisición ${entry.purchase.code}`,
                destination: detail.location.name,
                reason: "Ingreso confirmado por recepción",
                referenceType: "InventoryEntry",
                referenceId: entry.id,
                performedById: userId,
              },
            });
          }
          updatedSupplies.push(supply);
        }
        await tx.purchaseDetail.update({
          where: { id: detail.purchaseDetailId },
          data: { enteredQuantity: { increment: accepted } },
        });
      }

      const purchaseDetails = await tx.purchaseDetail.findMany({ where: { purchaseId: entry.purchaseId } });
      const complete = purchaseDetails.every((line) =>
        line.enteredQuantity.greaterThanOrEqualTo(line.quantity),
      );
      const receivedAny = purchaseDetails.some((line) => line.enteredQuantity.greaterThan(0));
      const hasIncidents = entry.details.some(
        (line) =>
          line.damagedQuantity.greaterThan(0) ||
          line.rejectedQuantity.greaterThan(0) ||
          line.missingQuantity.greaterThan(0),
      );
      const purchaseStatus = complete
        ? "ENTERED"
        : receivedAny || hasIncidents
          ? "PARTIALLY_ENTERED"
          : "CONFIRMED";
      await tx.purchase.update({
        where: { id: entry.purchaseId },
        data: { status: purchaseStatus, version: { increment: 1 } },
      });
      const saved = await tx.inventoryEntry.update({
        where: { id },
        data: { status: "CONFIRMED", confirmedAt: new Date() },
        include: {
          details: { include: { purchaseDetail: true, assetSpecs: true } },
          purchase: true,
          warehouse: true,
        },
      });
      await writeAudit(tx, {
        userId,
        action: "CONFIRM",
        module: "INVENTORY",
        entity: "InventoryEntry",
        recordId: id,
        previousValues: entry,
        newValues: { entry: saved, assets: createdAssets, supplies: updatedSupplies },
      });
      return { entry: saved, createdAssets, updatedSupplies };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );

export const adjustSupply = (
  input: { supplyId: string; quantity: number; reason: string; authorizedById: string },
  userId: string,
) =>
  prisma.$transaction(
    async (tx) => {
      if (input.authorizedById === userId)
        throw new AppError(
          409,
          "SEPARATION_OF_DUTIES",
          "La misma persona no puede ejecutar y autorizar un ajuste",
        );
      const authorizer = await tx.user.findFirst({
        where: {
          id: input.authorizedById,
          status: "ACTIVE",
          deletedAt: null,
          userRoles: {
            some: {
              role: {
                active: true,
                permissions: {
                  some: { permission: { code: { in: ["inventory.adjust", "audits.approve"] } } },
                },
              },
            },
          },
        },
      });
      if (!authorizer)
        throw new AppError(
          422,
          "INVALID_AUTHORIZER",
          "El autorizador no está activo o no posee el permiso requerido",
        );
      const supply = await tx.supply.findFirst({
        where: { id: input.supplyId, active: true, deletedAt: null },
      });
      if (!supply) throw new AppError(404, "NOT_FOUND", "Suministro no encontrado");
      const nextBalance = supply.stock.add(input.quantity);
      if (nextBalance.lessThan(0))
        throw new AppError(409, "INSUFFICIENT_STOCK", "El ajuste dejaría existencias negativas");
      const updated = await tx.supply.update({
        where: { id: supply.id, version: supply.version },
        data: { stock: nextBalance, version: { increment: 1 } },
      });
      await tx.inventoryMovement.create({
        data: {
          type: "ADJUSTMENT",
          supplyId: supply.id,
          quantity: input.quantity,
          previousBalance: supply.stock,
          newBalance: nextBalance,
          reason: input.reason,
          referenceType: "SupplyAdjustment",
          referenceId: supply.id,
          performedById: userId,
          authorizedById: input.authorizedById,
          originDepartmentId: supply.departmentId,
          destinationDepartmentId: supply.departmentId,
        },
      });
      await writeAudit(tx, {
        userId,
        action: "ADJUST",
        module: "INVENTORY",
        entity: "Supply",
        recordId: supply.id,
        previousValues: supply,
        newValues: updated,
        reason: input.reason,
      });
      return updated;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );

export const cancelEntry = (id: string, reason: string, userId: string) =>
  prisma.$transaction(async (tx) => {
    const entry = await tx.inventoryEntry.findUnique({ where: { id }, include: { details: true } });
    if (!entry) throw new AppError(404, "NOT_FOUND", "Ingreso no encontrado");
    if (entry.status !== "DRAFT")
      throw new AppError(409, "INVALID_STATE", "Solo puede anularse un ingreso en borrador");
    const saved = await tx.inventoryEntry.update({
      where: { id },
      data: {
        status: "CANCELLED",
        cancellationReason: reason,
        cancelledById: userId,
        cancelledAt: new Date(),
      },
    });
    await writeAudit(tx, {
      userId,
      action: "CANCEL",
      module: "INVENTORY",
      entity: "InventoryEntry",
      recordId: id,
      previousValues: entry,
      newValues: saved,
      reason,
    });
    return saved;
  });

export const reserveAsset = (id: string, reserve: boolean, reason: string, userId: string) =>
  prisma.$transaction(async (tx) => {
    const asset = await tx.asset.findFirst({ where: { id, deletedAt: null } });
    if (!asset) throw new AppError(404, "NOT_FOUND", "Bien no encontrado");
    const expected = reserve ? "AVAILABLE" : "RESERVED";
    const next = reserve ? "RESERVED" : "AVAILABLE";
    if (asset.administrativeStatus !== expected)
      throw new AppError(
        409,
        "INVALID_STATE",
        reserve ? "Solo puede reservarse un bien disponible" : "Solo puede liberarse un bien reservado",
      );
    const saved = await tx.asset.update({
      where: { id, version: asset.version },
      data: { administrativeStatus: next, version: { increment: 1 } },
    });
    await tx.inventoryMovement.create({
      data: {
        type: "RESERVATION",
        assetId: id,
        quantity: 0,
        previousBalance: 1,
        newBalance: 1,
        origin: asset.locationId,
        destination: asset.locationId,
        reason,
        referenceType: "AssetReservation",
        referenceId: id,
        performedById: userId,
        originDepartmentId: asset.departmentId,
        destinationDepartmentId: asset.departmentId,
      },
    });
    await writeAudit(tx, {
      userId,
      action: reserve ? "RESERVE" : "RELEASE",
      module: "INVENTORY",
      entity: "Asset",
      recordId: id,
      previousValues: asset,
      newValues: saved,
      reason,
    });
    return saved;
  });

export const updateAsset = (
  id: string,
  input: Record<string, unknown> & { version: number },
  userId: string,
) =>
  prisma.$transaction(async (tx) => {
    const previous = await tx.asset.findFirst({ where: { id, deletedAt: null } });
    if (!previous) throw new AppError(404, "NOT_FOUND", "Bien no encontrado");
    if (previous.version !== input.version)
      throw new AppError(409, "STALE_VERSION", "El bien fue actualizado por otro usuario");
    const { version, ...data } = input;
    if (typeof data.categoryId === "string") {
      const category = await tx.category.findFirst({
        where: { id: data.categoryId, active: true, deletedAt: null },
      });
      if (!category) throw new AppError(422, "INVALID_CATEGORY", "La categoría no está activa");
    }
    if (typeof data.brandId === "string") {
      const brand = await tx.brand.findFirst({
        where: { id: data.brandId, active: true, deletedAt: null },
      });
      if (!brand) throw new AppError(422, "INVALID_BRAND", "La marca no está activa");
    }
    const saved = await tx.asset.update({
      where: { id, version },
      data: { ...data, version: { increment: 1 } },
    });
    await writeAudit(tx, {
      userId,
      action: "UPDATE",
      module: "INVENTORY",
      entity: "Asset",
      recordId: id,
      previousValues: previous,
      newValues: saved,
    });
    return saved;
  });

export const updateSupply = (
  id: string,
  input: Record<string, unknown> & { version: number },
  userId: string,
) =>
  prisma.$transaction(async (tx) => {
    const previous = await tx.supply.findFirst({ where: { id, deletedAt: null } });
    if (!previous) throw new AppError(404, "NOT_FOUND", "Suministro no encontrado");
    if (previous.version !== input.version)
      throw new AppError(409, "STALE_VERSION", "El suministro fue actualizado por otro usuario");
    const { version, locationId, ...data } = input;
    const [category, unit] = await Promise.all([
      typeof data.categoryId === "string"
        ? tx.category.findFirst({ where: { id: data.categoryId, active: true, deletedAt: null } })
        : Promise.resolve(true),
      typeof data.unitId === "string"
        ? tx.unit.findFirst({ where: { id: data.unitId, active: true, deletedAt: null } })
        : Promise.resolve(true),
    ]);
    if (!category) throw new AppError(422, "INVALID_CATEGORY", "La categoría no está activa");
    if (!unit) throw new AppError(422, "INVALID_UNIT", "La unidad de medida no está activa");
    if (data.active === false && previous.stock.greaterThan(0))
      throw new AppError(
        409,
        "SUPPLY_HAS_STOCK",
        "No puede desactivar un suministro que todavía tiene existencias",
      );
    if (typeof locationId === "string") {
      const location = await tx.location.findFirst({
        where: { id: locationId, warehouseId: previous.warehouseId, active: true, deletedAt: null },
      });
      if (!location)
        throw new AppError(
          422,
          "LOCATION_WAREHOUSE_MISMATCH",
          "La ubicación no pertenece a la bodega del suministro",
        );
    }
    const saved = await tx.supply.update({
      where: { id, version },
      data: { ...data, ...(locationId ? { locationId: String(locationId) } : {}), version: { increment: 1 } },
    });
    await writeAudit(tx, {
      userId,
      action: "UPDATE",
      module: "INVENTORY",
      entity: "Supply",
      recordId: id,
      previousValues: previous,
      newValues: saved,
    });
    return saved;
  });
