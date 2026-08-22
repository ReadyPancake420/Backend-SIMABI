import { Prisma, type AssetStatus } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { writeAudit } from "../../services/audit.service.js";
import { AppError } from "../../utils/app-error.js";
import { nextCode } from "../../utils/sequence.js";
import { assetMachine } from "../../utils/state-machine.js";
import { allDeliveryItemsReturned, returnDestinationAssetStatus } from "./operation.rules.js";

const employeeInclude = { select: { id: true, code: true, firstName: true, lastName: true } } as const;

export const createDelivery = (input: any, userId: string) =>
  prisma.$transaction(async (tx) => {
    const [department, location, employee] = await Promise.all([
      tx.department.findFirst({ where: { id: input.departmentId, active: true, deletedAt: null } }),
      tx.location.findFirst({ where: { id: input.destinationLocationId, active: true, deletedAt: null } }),
      input.employeeId
        ? tx.employee.findFirst({ where: { id: input.employeeId, active: true, deletedAt: null } })
        : null,
    ]);
    if (!department) throw new AppError(422, "INVALID_DEPARTMENT", "La dependencia receptora no está activa");
    if (!location) throw new AppError(422, "INVALID_LOCATION", "La ubicación de destino no está activa");
    if (input.employeeId && (!employee || employee.departmentId !== input.departmentId))
      throw new AppError(
        422,
        "INVALID_RECIPIENT",
        "El empleado receptor no está activo o no pertenece a la dependencia seleccionada",
      );
    const seen = new Set<string>();
    for (const item of input.items) {
      const key = item.assetId ? `A:${item.assetId}` : `S:${item.supplyId}`;
      if (seen.has(key))
        throw new AppError(422, "DUPLICATE_DELIVERY_ITEM", "Un producto no puede repetirse en la entrega");
      seen.add(key);
      if (item.assetId && item.quantity !== 1)
        throw new AppError(
          422,
          "INVALID_ASSET_QUANTITY",
          "Los bienes individuales se entregan de uno en uno",
        );
    }
    const code = await nextCode(tx, "ENT");
    const delivery = await tx.delivery.create({
      data: { ...input, code, deliveredById: userId, items: { create: input.items } },
      include: {
        department: true,
        employee: employeeInclude,
        items: { include: { asset: true, supply: true } },
      },
    });
    await writeAudit(tx, {
      userId,
      action: "CREATE",
      module: "DELIVERIES",
      entity: "Delivery",
      recordId: delivery.id,
      newValues: delivery,
    });
    return delivery;
  });

export const submitDelivery = (id: string, userId: string) =>
  prisma.$transaction(async (tx) => {
    const delivery = await tx.delivery.findUnique({ where: { id }, include: { items: true } });
    if (!delivery) throw new AppError(404, "NOT_FOUND", "Entrega no encontrada");
    if (delivery.status !== "DRAFT")
      throw new AppError(409, "INVALID_STATE", "Solo una entrega en borrador puede enviarse a confirmación");
    for (const item of delivery.items) {
      if (item.assetId) {
        const asset = await tx.asset.findUnique({ where: { id: item.assetId } });
        if (!asset || asset.deletedAt || asset.administrativeStatus !== "AVAILABLE")
          throw new AppError(409, "ASSET_NOT_AVAILABLE", "Uno de los bienes ya no está disponible");
      } else {
        const supply = await tx.supply.findUnique({ where: { id: item.supplyId! } });
        if (!supply || supply.deletedAt || supply.stock.lessThan(item.quantity))
          throw new AppError(
            409,
            "INSUFFICIENT_STOCK",
            "Existencias insuficientes para uno de los suministros",
          );
      }
    }
    const saved = await tx.delivery.update({
      where: { id, status: "DRAFT" },
      data: { status: "PENDING" },
    });
    await writeAudit(tx, {
      userId,
      action: "SUBMIT",
      module: "DELIVERIES",
      entity: "Delivery",
      recordId: id,
      previousValues: delivery,
      newValues: saved,
    });
    return saved;
  });

export const confirmDelivery = (id: string, userId: string) =>
  prisma.$transaction(
    async (tx) => {
      const delivery = await tx.delivery.findUnique({
        where: { id, status: "PENDING" },
        include: { department: true, employee: employeeInclude, items: true },
      });
      if (!delivery) throw new AppError(404, "NOT_FOUND", "Entrega no encontrada");
      if (delivery.status !== "PENDING")
        throw new AppError(409, "INVALID_STATE", "La entrega no está pendiente de confirmación");
      for (const item of delivery.items) {
        if (item.assetId) {
          const asset = await tx.asset.findUnique({ where: { id: item.assetId } });
          if (!asset || asset.administrativeStatus !== "AVAILABLE")
            throw new AppError(409, "ASSET_NOT_AVAILABLE", "Uno de los bienes ya no está disponible");
          assetMachine.assert(asset.administrativeStatus, "ASSIGNED", "el bien");
          await tx.asset.update({
            where: { id: asset.id, version: asset.version },
            data: {
              administrativeStatus: "ASSIGNED",
              departmentId: delivery.departmentId,
              responsibleEmployeeId: delivery.employeeId,
              locationId: delivery.destinationLocationId,
              version: { increment: 1 },
            },
          });
          await tx.inventoryMovement.create({
            data: {
              type: "DELIVERY",
              assetId: asset.id,
              quantity: 1,
              origin: asset.locationId,
              destination: delivery.destinationLocationId,
              reason: `Entrega ${delivery.code}`,
              referenceType: "Delivery",
              referenceId: delivery.id,
              performedById: userId,
              authorizedById: userId,
              destinationDepartmentId: delivery.departmentId,
            },
          });
        } else {
          const supply = await tx.supply.findUnique({ where: { id: item.supplyId! } });
          if (!supply || supply.stock.lessThan(item.quantity))
            throw new AppError(409, "INSUFFICIENT_STOCK", "Existencias insuficientes");
          const next = supply.stock.minus(item.quantity);
          await tx.supply.update({
            where: { id: supply.id, version: supply.version },
            data: { stock: next, version: { increment: 1 } },
          });
          await tx.inventoryMovement.create({
            data: {
              type: "DELIVERY",
              supplyId: supply.id,
              quantity: item.quantity.negated(),
              previousBalance: supply.stock,
              newBalance: next,
              origin: supply.locationId,
              destination: delivery.department.name,
              reason: `Entrega ${delivery.code}`,
              referenceType: "Delivery",
              referenceId: delivery.id,
              performedById: userId,
              authorizedById: userId,
              destinationDepartmentId: delivery.departmentId,
            },
          });
        }
      }
      const saved = await tx.delivery.update({
        where: { id },
        data: { status: "RECEIVED", confirmedById: userId, confirmedAt: new Date(), signedAt: new Date() },
        include: {
          department: true,
          employee: employeeInclude,
          items: { include: { asset: true, supply: true } },
        },
      });
      await writeAudit(tx, {
        userId,
        action: "CONFIRM",
        module: "DELIVERIES",
        entity: "Delivery",
        recordId: id,
        previousValues: delivery,
        newValues: saved,
      });
      return saved;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );

export const returnDeliveryItem = (deliveryId: string, input: any, userId: string) =>
  prisma.$transaction(
    async (tx) => {
      const item = await tx.deliveryItem.findFirst({
        where: { id: input.deliveryItemId, deliveryId },
        include: { delivery: true, asset: true, supply: true },
      });
      if (!item) throw new AppError(404, "NOT_FOUND", "Detalle de entrega no encontrado");
      if (!["RECEIVED", "PARTIALLY_RETURNED"].includes(item.delivery.status))
        throw new AppError(409, "INVALID_STATE", "La entrega no admite devoluciones");
      const remaining = item.quantity.minus(item.returnedQuantity);
      if (new Prisma.Decimal(input.quantity).greaterThan(remaining))
        throw new AppError(409, "OVER_RETURN", "La devolución supera la cantidad pendiente");
      if (item.assetId && input.quantity !== 1)
        throw new AppError(422, "INVALID_ASSET_QUANTITY", "La devolución de un bien debe ser por una unidad");
      if (item.asset && !input.physicalCondition)
        throw new AppError(
          422,
          "PHYSICAL_CONDITION_REQUIRED",
          "Indique el estado físico del bien al devolverlo",
        );
      if (
        item.asset &&
        (item.asset.administrativeStatus !== "ASSIGNED" ||
          item.asset.departmentId !== item.delivery.departmentId ||
          item.asset.responsibleEmployeeId !== item.delivery.employeeId)
      )
        throw new AppError(
          409,
          "ASSET_ASSIGNMENT_CHANGED",
          "El bien ya no está asignado al receptor original de esta entrega",
        );
      const code = await nextCode(tx, "DEV");
      const record = await tx.returnRecord.create({
        data: {
          code,
          deliveryId,
          assetId: item.assetId,
          supplyId: item.supplyId,
          quantity: input.quantity,
          employeeId: item.delivery.employeeId,
          departmentId: item.delivery.departmentId,
          physicalCondition: input.physicalCondition,
          destination: input.destination,
          reason: input.reason,
          observations: input.observations,
          receivedById: userId,
        },
      });
      if (item.asset) {
        const status = returnDestinationAssetStatus(input.destination);
        await tx.asset.update({
          where: { id: item.asset.id, version: item.asset.version },
          data: {
            administrativeStatus: status,
            physicalCondition: input.physicalCondition ?? item.asset.physicalCondition,
            responsibleEmployeeId: null,
            departmentId: null,
            version: { increment: 1 },
          },
        });
        await tx.inventoryMovement.create({
          data: {
            type: "RETURN",
            assetId: item.asset.id,
            quantity: 1,
            origin: item.delivery.departmentId,
            destination: input.destination,
            reason: `${input.reason} · Devolución ${code}`,
            referenceType: "ReturnRecord",
            referenceId: record.id,
            performedById: userId,
            originDepartmentId: item.delivery.departmentId,
          },
        });
      } else if (item.supply) {
        if (input.destination !== "AVAILABLE")
          throw new AppError(
            422,
            "INVALID_SUPPLY_DESTINATION",
            "Un suministro retornado solo puede reintegrarse como disponible",
          );
        const next = item.supply.stock.add(input.quantity);
        await tx.supply.update({
          where: { id: item.supply.id, version: item.supply.version },
          data: { stock: next, version: { increment: 1 } },
        });
        await tx.inventoryMovement.create({
          data: {
            type: "RETURN",
            supplyId: item.supply.id,
            quantity: input.quantity,
            previousBalance: item.supply.stock,
            newBalance: next,
            origin: item.delivery.departmentId,
            destination: item.supply.locationId,
            reason: `${input.reason} · Devolución ${code}`,
            referenceType: "ReturnRecord",
            referenceId: record.id,
            performedById: userId,
            originDepartmentId: item.delivery.departmentId,
          },
        });
      }
      await tx.deliveryItem.update({
        where: { id: item.id },
        data: { returnedQuantity: { increment: input.quantity } },
      });
      const all = await tx.deliveryItem.findMany({ where: { deliveryId } });
      const fullyReturned = allDeliveryItemsReturned(all);
      await tx.delivery.update({
        where: { id: deliveryId },
        data: { status: fullyReturned ? "RETURNED" : "PARTIALLY_RETURNED" },
      });
      await writeAudit(tx, {
        userId,
        action: "RETURN",
        module: "DELIVERIES",
        entity: "ReturnRecord",
        recordId: record.id,
        newValues: record,
      });
      return record;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );

export const createTransfer = (input: any, userId: string) =>
  prisma.$transaction(
    async (tx) => {
      const [asset, location, department, employee] = await Promise.all([
        tx.asset.findFirst({ where: { id: input.assetId, deletedAt: null } }),
        tx.location.findFirst({
          where: { id: input.destinationLocationId, active: true, deletedAt: null },
        }),
        input.destinationDepartmentId
          ? tx.department.findFirst({
              where: { id: input.destinationDepartmentId, active: true, deletedAt: null },
            })
          : null,
        input.newEmployeeId
          ? tx.employee.findFirst({ where: { id: input.newEmployeeId, active: true, deletedAt: null } })
          : null,
      ]);
      if (!asset || !["AVAILABLE", "ASSIGNED"].includes(asset.administrativeStatus))
        throw new AppError(409, "ASSET_NOT_TRANSFERABLE", "El bien no está disponible para traslado");
      if (!location) throw new AppError(422, "INVALID_LOCATION", "La ubicación de destino no está activa");
      if (input.destinationDepartmentId && !department)
        throw new AppError(422, "INVALID_DEPARTMENT", "La dependencia de destino no está activa");
      if (input.newEmployeeId && (!employee || employee.departmentId !== input.destinationDepartmentId))
        throw new AppError(
          422,
          "INVALID_RESPONSIBLE",
          "El nuevo responsable no está activo o no pertenece a la dependencia de destino",
        );
      if (
        asset.locationId === input.destinationLocationId &&
        asset.departmentId === (input.destinationDepartmentId ?? null) &&
        asset.responsibleEmployeeId === (input.newEmployeeId ?? null)
      )
        throw new AppError(422, "NO_CHANGES", "El traslado no modifica ubicación ni responsable");
      const code = await nextCode(tx, "TRA");
      const transfer = await tx.transfer.create({
        data: {
          ...input,
          code,
          originDepartmentId: asset.departmentId,
          previousEmployeeId: asset.responsibleEmployeeId,
          originLocationId: asset.locationId,
          requestedById: userId,
        },
      });
      await tx.asset.update({
        where: { id: asset.id, version: asset.version },
        data: { administrativeStatus: "IN_TRANSFER", version: { increment: 1 } },
      });
      await writeAudit(tx, {
        userId,
        action: "REQUEST",
        module: "TRANSFERS",
        entity: "Transfer",
        recordId: transfer.id,
        newValues: transfer,
      });
      return transfer;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );

export const decideTransfer = (
  id: string,
  action: "authorize" | "reject" | "complete" | "cancel",
  userId: string,
  reason?: string,
) =>
  prisma.$transaction(async (tx) => {
    const transfer = await tx.transfer.findUnique({ where: { id }, include: { asset: true } });
    if (!transfer) throw new AppError(404, "NOT_FOUND", "Traslado no encontrado");
    if (action === "authorize" && transfer.status !== "REQUESTED")
      throw new AppError(409, "INVALID_STATE", "El traslado no está solicitado");
    if (action === "complete" && transfer.status !== "AUTHORIZED")
      throw new AppError(409, "INVALID_STATE", "El traslado debe estar autorizado");
    if (action === "reject" && transfer.status !== "REQUESTED")
      throw new AppError(409, "INVALID_STATE", "Solo se puede rechazar una solicitud pendiente");
    if (action === "cancel" && !["REQUESTED", "AUTHORIZED"].includes(transfer.status))
      throw new AppError(409, "INVALID_STATE", "El traslado ya no puede anularse");
    if (action === "authorize" && transfer.requestedById === userId)
      throw new AppError(409, "SEPARATION_OF_DUTIES", "El solicitante no puede autorizar su propio traslado");
    if (action === "complete" && transfer.asset.administrativeStatus !== "IN_TRANSFER")
      throw new AppError(409, "ASSET_STATE_CHANGED", "El bien ya no está reservado para este traslado");
    if (action === "reject" || action === "cancel") {
      const restored: AssetStatus =
        transfer.previousEmployeeId || transfer.originDepartmentId ? "ASSIGNED" : "AVAILABLE";
      await tx.asset.update({
        where: { id: transfer.assetId, version: transfer.asset.version },
        data: { administrativeStatus: restored, version: { increment: 1 } },
      });
    }
    if (action === "complete") {
      const status: AssetStatus =
        transfer.newEmployeeId || transfer.destinationDepartmentId ? "ASSIGNED" : "AVAILABLE";
      await tx.asset.update({
        where: { id: transfer.assetId, version: transfer.asset.version },
        data: {
          locationId: transfer.destinationLocationId,
          departmentId: transfer.destinationDepartmentId,
          responsibleEmployeeId: transfer.newEmployeeId,
          administrativeStatus: status,
          version: { increment: 1 },
        },
      });
      await tx.inventoryMovement.create({
        data: {
          type: "TRANSFER",
          assetId: transfer.assetId,
          quantity: 1,
          origin: transfer.originLocationId,
          destination: transfer.destinationLocationId,
          reason: transfer.reason,
          referenceType: "Transfer",
          referenceId: transfer.id,
          performedById: userId,
          authorizedById: transfer.authorizedById,
          originDepartmentId: transfer.originDepartmentId,
          destinationDepartmentId: transfer.destinationDepartmentId,
        },
      });
    }
    const saved = await tx.transfer.update({
      where: { id, status: transfer.status },
      data:
        action === "authorize"
          ? { status: "AUTHORIZED", authorizedById: userId, authorizedAt: new Date() }
          : action === "complete"
            ? { status: "COMPLETED", performedById: userId, completedAt: new Date() }
            : action === "cancel"
              ? {
                  status: "CANCELLED",
                  cancelledById: userId,
                  cancelledAt: new Date(),
                  decisionReason: reason,
                }
              : { status: "REJECTED", authorizedById: userId, decisionReason: reason },
    });
    await writeAudit(tx, {
      userId,
      action: action.toUpperCase(),
      module: "TRANSFERS",
      entity: "Transfer",
      recordId: id,
      previousValues: transfer,
      newValues: saved,
      reason,
    });
    return saved;
  });

export const createLoan = (input: any, userId: string) =>
  prisma.$transaction(async (tx) => {
    const [asset, employee] = await Promise.all([
      tx.asset.findFirst({ where: { id: input.assetId, deletedAt: null } }),
      tx.employee.findFirst({
        where: { id: input.employeeId, active: true, deletedAt: null },
        include: { department: true },
      }),
    ]);
    if (!asset || asset.administrativeStatus !== "AVAILABLE")
      throw new AppError(409, "ASSET_NOT_AVAILABLE", "El bien no está disponible para préstamo");
    if (!employee || !employee.department.active || employee.department.deletedAt)
      throw new AppError(422, "INVALID_EMPLOYEE", "El responsable del préstamo no está activo");
    const code = await nextCode(tx, "PRE");
    const loan = await tx.loan.create({
      data: {
        ...input,
        code,
        deliveredById: userId,
        departmentId: employee.departmentId,
        previousDepartmentId: asset.departmentId,
        previousResponsibleEmployeeId: asset.responsibleEmployeeId,
      },
    });
    await tx.asset.update({
      where: { id: asset.id, version: asset.version },
      data: {
        administrativeStatus: "LOANED",
        responsibleEmployeeId: input.employeeId,
        departmentId: employee.departmentId,
        version: { increment: 1 },
      },
    });
    await tx.inventoryMovement.create({
      data: {
        type: "LOAN",
        assetId: asset.id,
        quantity: 1,
        origin: asset.locationId,
        destination: input.employeeId,
        reason: `Préstamo ${code}`,
        referenceType: "Loan",
        referenceId: loan.id,
        performedById: userId,
        originDepartmentId: asset.departmentId,
        destinationDepartmentId: employee.departmentId,
      },
    });
    await writeAudit(tx, {
      userId,
      action: "CREATE",
      module: "LOANS",
      entity: "Loan",
      recordId: loan.id,
      newValues: loan,
    });
    return loan;
  });

export const returnLoan = (id: string, input: any, userId: string) =>
  prisma.$transaction(async (tx) => {
    const loan = await tx.loan.findUnique({ where: { id }, include: { asset: true } });
    if (!loan) throw new AppError(404, "NOT_FOUND", "Préstamo no encontrado");
    if (!["ACTIVE", "OVERDUE"].includes(loan.status))
      throw new AppError(409, "INVALID_STATE", "El préstamo ya no está activo");
    const status: AssetStatus = ["BAD", "UNSERVICEABLE"].includes(input.conditionIn)
      ? "DAMAGED"
      : "AVAILABLE";
    const saved = await tx.loan.update({
      where: { id, status: loan.status },
      data: { ...input, returnedById: userId, returnedAt: new Date(), status: "RETURNED" },
    });
    await tx.asset.update({
      where: { id: loan.assetId, version: loan.asset.version },
      data: {
        administrativeStatus: status,
        physicalCondition: input.conditionIn,
        responsibleEmployeeId: loan.previousResponsibleEmployeeId,
        departmentId: loan.previousDepartmentId,
        version: { increment: 1 },
      },
    });
    await tx.inventoryMovement.create({
      data: {
        type: "LOAN_RETURN",
        assetId: loan.assetId,
        quantity: 1,
        origin: loan.employeeId,
        destination: loan.asset.locationId,
        reason: `Devolución de préstamo ${loan.code}`,
        referenceType: "Loan",
        referenceId: loan.id,
        performedById: userId,
        originDepartmentId: loan.asset.departmentId,
        destinationDepartmentId: loan.previousDepartmentId,
      },
    });
    await writeAudit(tx, {
      userId,
      action: "RETURN",
      module: "LOANS",
      entity: "Loan",
      recordId: id,
      previousValues: loan,
      newValues: saved,
      reason: input.incident,
    });
    return saved;
  });

export const cancelLoan = (id: string, reason: string, userId: string) =>
  prisma.$transaction(async (tx) => {
    const loan = await tx.loan.findUnique({ where: { id }, include: { asset: true } });
    if (!loan) throw new AppError(404, "NOT_FOUND", "Préstamo no encontrado");
    if (!["ACTIVE", "OVERDUE"].includes(loan.status))
      throw new AppError(409, "INVALID_STATE", "El préstamo ya no puede anularse");
    if (loan.asset.administrativeStatus !== "LOANED" || loan.asset.responsibleEmployeeId !== loan.employeeId)
      throw new AppError(409, "ASSET_STATE_CHANGED", "El estado o responsable del bien ya cambió");
    const saved = await tx.loan.update({
      where: { id, status: loan.status },
      data: {
        status: "CANCELLED",
        cancelledById: userId,
        cancellationReason: reason,
        cancelledAt: new Date(),
      },
    });
    await tx.asset.update({
      where: { id: loan.assetId, version: loan.asset.version },
      data: {
        administrativeStatus: "AVAILABLE",
        responsibleEmployeeId: loan.previousResponsibleEmployeeId,
        departmentId: loan.previousDepartmentId,
        version: { increment: 1 },
      },
    });
    await tx.inventoryMovement.create({
      data: {
        type: "LOAN_RETURN",
        assetId: loan.assetId,
        quantity: 1,
        origin: loan.employeeId,
        destination: loan.asset.locationId,
        reason: `Anulación de préstamo ${loan.code}: ${reason}`,
        referenceType: "Loan",
        referenceId: loan.id,
        performedById: userId,
        originDepartmentId: loan.asset.departmentId,
        destinationDepartmentId: loan.previousDepartmentId,
      },
    });
    await writeAudit(tx, {
      userId,
      action: "CANCEL",
      module: "LOANS",
      entity: "Loan",
      recordId: id,
      previousValues: loan,
      newValues: saved,
      reason,
    });
    return saved;
  });

export const requestMaintenance = (input: any, userId: string) =>
  prisma.$transaction(async (tx) => {
    const [asset, supplier, activeMaintenance] = await Promise.all([
      tx.asset.findFirst({ where: { id: input.assetId, deletedAt: null } }),
      input.supplierId
        ? tx.supplier.findFirst({ where: { id: input.supplierId, active: true, deletedAt: null } })
        : null,
      tx.maintenanceRecord.findFirst({
        where: {
          assetId: input.assetId,
          status: { in: ["REQUESTED", "AUTHORIZED", "IN_PROGRESS"] },
        },
        select: { id: true },
      }),
    ]);
    if (!asset || !["AVAILABLE", "ASSIGNED", "DAMAGED", "IN_REVIEW"].includes(asset.administrativeStatus))
      throw new AppError(
        409,
        "ASSET_NOT_MAINTAINABLE",
        "El bien no puede enviarse a mantenimiento en su estado actual",
      );
    if (input.supplierId && !supplier)
      throw new AppError(422, "INVALID_SUPPLIER", "El proveedor de mantenimiento no está activo");
    if (activeMaintenance)
      throw new AppError(409, "MAINTENANCE_ALREADY_ACTIVE", "El bien ya tiene un mantenimiento activo");
    if (input.estimatedReturn && input.estimatedReturn < input.sentAt)
      throw new AppError(422, "INVALID_DATE_RANGE", "La fecha estimada no puede ser anterior a la salida");
    const code = await nextCode(tx, "MAN");
    const record = await tx.maintenanceRecord.create({
      data: {
        ...input,
        code,
        requestedById: userId,
        departmentId: asset.departmentId,
        previousAssetStatus: asset.administrativeStatus,
      },
    });
    await tx.asset.update({
      where: { id: asset.id, version: asset.version },
      data: { administrativeStatus: "IN_REVIEW", version: { increment: 1 } },
    });
    await writeAudit(tx, {
      userId,
      action: "REQUEST",
      module: "MAINTENANCE",
      entity: "MaintenanceRecord",
      recordId: record.id,
      newValues: record,
    });
    return record;
  });

export const authorizeMaintenance = (id: string, userId: string) =>
  prisma.$transaction(async (tx) => {
    const record = await tx.maintenanceRecord.findUnique({ where: { id }, include: { asset: true } });
    if (!record || record.status !== "REQUESTED")
      throw new AppError(409, "INVALID_STATE", "El mantenimiento no está pendiente de autorización");
    if (record.requestedById === userId)
      throw new AppError(
        409,
        "SEPARATION_OF_DUTIES",
        "El solicitante no puede autorizar su propio mantenimiento",
      );
    const saved = await tx.maintenanceRecord.update({
      where: { id, status: "REQUESTED" },
      data: { status: "AUTHORIZED", authorizedById: userId },
    });
    await writeAudit(tx, {
      userId,
      action: "AUTHORIZE",
      module: "MAINTENANCE",
      entity: "MaintenanceRecord",
      recordId: id,
      previousValues: record,
      newValues: saved,
    });
    return saved;
  });

export const startMaintenance = (id: string, userId: string) =>
  prisma.$transaction(async (tx) => {
    const record = await tx.maintenanceRecord.findUnique({ where: { id }, include: { asset: true } });
    if (!record || record.status !== "AUTHORIZED")
      throw new AppError(409, "INVALID_STATE", "El mantenimiento debe estar autorizado");
    if (record.asset.administrativeStatus !== "IN_REVIEW")
      throw new AppError(409, "ASSET_STATE_CHANGED", "El bien ya no está reservado para mantenimiento");
    if (record.sentAt > new Date())
      throw new AppError(409, "MAINTENANCE_NOT_DUE", "La fecha de salida a mantenimiento aún no ha llegado");
    const saved = await tx.maintenanceRecord.update({
      where: { id, status: "AUTHORIZED" },
      data: { status: "IN_PROGRESS" },
    });
    await tx.asset.update({
      where: { id: record.assetId, version: record.asset.version },
      data: { administrativeStatus: "IN_MAINTENANCE", version: { increment: 1 } },
    });
    await tx.inventoryMovement.create({
      data: {
        type: "MAINTENANCE_OUT",
        assetId: record.assetId,
        quantity: 1,
        origin: record.asset.locationId,
        destination: record.technician ?? record.supplierId ?? "Taller",
        reason: record.failure,
        referenceType: "MaintenanceRecord",
        referenceId: id,
        performedById: userId,
        authorizedById: record.authorizedById,
        originDepartmentId: record.asset.departmentId,
      },
    });
    await writeAudit(tx, {
      userId,
      action: "START",
      module: "MAINTENANCE",
      entity: "MaintenanceRecord",
      recordId: id,
      previousValues: record,
      newValues: saved,
    });
    return saved;
  });

export const completeMaintenance = (id: string, input: any, userId: string) =>
  prisma.$transaction(async (tx) => {
    const record = await tx.maintenanceRecord.findUnique({ where: { id }, include: { asset: true } });
    if (!record || record.status !== "IN_PROGRESS")
      throw new AppError(409, "INVALID_STATE", "El mantenimiento no está en proceso");
    if (input.returnedAt < record.sentAt || input.returnedAt > new Date())
      throw new AppError(
        422,
        "INVALID_RETURN_DATE",
        "La fecha de retorno debe estar entre la salida y la fecha actual",
      );
    const { physicalCondition, operational, ...maintenanceData } = input;
    const status: AssetStatus = operational
      ? record.previousAssetStatus === "ASSIGNED"
        ? "ASSIGNED"
        : "AVAILABLE"
      : "DAMAGED";
    const saved = await tx.maintenanceRecord.update({
      where: { id, status: "IN_PROGRESS" },
      data: { ...maintenanceData, status: "COMPLETED" },
    });
    await tx.asset.update({
      where: { id: record.assetId, version: record.asset.version },
      data: { administrativeStatus: status, physicalCondition, version: { increment: 1 } },
    });
    await tx.inventoryMovement.create({
      data: {
        type: "MAINTENANCE_RETURN",
        assetId: record.assetId,
        quantity: 1,
        origin: record.technician ?? "Taller",
        destination: record.asset.locationId,
        reason: input.result,
        referenceType: "MaintenanceRecord",
        referenceId: id,
        performedById: userId,
        authorizedById: record.authorizedById,
        destinationDepartmentId: record.asset.departmentId,
      },
    });
    await writeAudit(tx, {
      userId,
      action: "COMPLETE",
      module: "MAINTENANCE",
      entity: "MaintenanceRecord",
      recordId: id,
      previousValues: record,
      newValues: saved,
    });
    return saved;
  });

export const cancelMaintenance = (id: string, reason: string, userId: string) =>
  prisma.$transaction(async (tx) => {
    const record = await tx.maintenanceRecord.findUnique({ where: { id }, include: { asset: true } });
    if (!record || !["REQUESTED", "AUTHORIZED", "IN_PROGRESS"].includes(record.status))
      throw new AppError(409, "INVALID_STATE", "El mantenimiento ya no puede cancelarse");
    if (!["IN_REVIEW", "IN_MAINTENANCE"].includes(record.asset.administrativeStatus))
      throw new AppError(409, "ASSET_STATE_CHANGED", "El estado del bien cambió durante el mantenimiento");
    const restored: AssetStatus =
      record.previousAssetStatus === "ASSIGNED" ? "ASSIGNED" : record.previousAssetStatus;
    const saved = await tx.maintenanceRecord.update({
      where: { id, status: record.status },
      data: {
        status: "CANCELLED",
        cancelledById: userId,
        cancellationReason: reason,
        cancelledAt: new Date(),
      },
    });
    await tx.asset.update({
      where: { id: record.assetId, version: record.asset.version },
      data: { administrativeStatus: restored, version: { increment: 1 } },
    });
    if (record.status === "IN_PROGRESS")
      await tx.inventoryMovement.create({
        data: {
          type: "MAINTENANCE_RETURN",
          assetId: record.assetId,
          quantity: 1,
          origin: record.technician ?? record.supplierId ?? "Taller",
          destination: record.asset.locationId,
          reason: `Cancelación de mantenimiento ${record.code}: ${reason}`,
          referenceType: "MaintenanceRecord",
          referenceId: id,
          performedById: userId,
          authorizedById: record.authorizedById,
          destinationDepartmentId: record.asset.departmentId,
        },
      });
    await writeAudit(tx, {
      userId,
      action: "CANCEL",
      module: "MAINTENANCE",
      entity: "MaintenanceRecord",
      recordId: id,
      previousValues: record,
      newValues: saved,
      reason,
    });
    return saved;
  });

export const requestDisposal = (input: any, userId: string) =>
  prisma.$transaction(async (tx) => {
    const asset = await tx.asset.findFirst({ where: { id: input.assetId, deletedAt: null } });
    if (
      !asset ||
      !["AVAILABLE", "DAMAGED", "LOST", "STOLEN", "IN_REVIEW"].includes(asset.administrativeStatus)
    )
      throw new AppError(
        409,
        "ASSET_NOT_DISPOSABLE",
        "El bien debe devolverse o cerrar sus movimientos antes de iniciar la baja",
      );
    const code = await nextCode(tx, "BAJ");
    const record = await tx.disposal.create({
      data: {
        ...input,
        code,
        requestedById: userId,
        departmentId: asset.departmentId,
        previousAssetStatus: asset.administrativeStatus,
      },
    });
    await tx.asset.update({
      where: { id: asset.id, version: asset.version },
      data: { administrativeStatus: "DISPOSAL_PENDING", version: { increment: 1 } },
    });
    await writeAudit(tx, {
      userId,
      action: "REQUEST",
      module: "DISPOSALS",
      entity: "Disposal",
      recordId: record.id,
      newValues: record,
    });
    return record;
  });

export const decideDisposal = (
  id: string,
  action: "authorize" | "reject" | "complete",
  resolution: string,
  userId: string,
) =>
  prisma.$transaction(async (tx) => {
    const record = await tx.disposal.findUnique({ where: { id }, include: { asset: true } });
    if (!record) throw new AppError(404, "NOT_FOUND", "Solicitud de baja no encontrada");
    if (action === "authorize" && !["REQUESTED", "UNDER_REVIEW"].includes(record.status))
      throw new AppError(409, "INVALID_STATE", "La baja no está pendiente de autorización");
    if (action === "reject" && !["REQUESTED", "UNDER_REVIEW"].includes(record.status))
      throw new AppError(409, "INVALID_STATE", "La baja no está pendiente de decisión");
    if (action === "complete" && record.status !== "AUTHORIZED")
      throw new AppError(409, "INVALID_STATE", "La baja debe estar autorizada");
    if (record.asset.administrativeStatus !== "DISPOSAL_PENDING")
      throw new AppError(409, "ASSET_STATE_CHANGED", "El estado del bien cambió durante la baja");
    if (action === "authorize" && record.requestedById === userId)
      throw new AppError(409, "SEPARATION_OF_DUTIES", "El solicitante no puede autorizar su propia baja");
    if (action === "reject")
      await tx.asset.update({
        where: { id: record.assetId, version: record.asset.version },
        data: {
          administrativeStatus: record.previousAssetStatus,
          version: { increment: 1 },
        },
      });
    if (action === "complete") {
      await tx.asset.update({
        where: { id: record.assetId, version: record.asset.version },
        data: {
          administrativeStatus: "DISPOSED",
          responsibleEmployeeId: null,
          departmentId: null,
          version: { increment: 1 },
        },
      });
      await tx.inventoryMovement.create({
        data: {
          type: "DISPOSAL",
          assetId: record.assetId,
          quantity: 1,
          origin: record.asset.locationId,
          destination: "Baja definitiva",
          reason: record.reason,
          referenceType: "Disposal",
          referenceId: id,
          performedById: userId,
          authorizedById: record.authorizedById,
          originDepartmentId: record.asset.departmentId,
        },
      });
    }
    const saved = await tx.disposal.update({
      where: { id, status: record.status },
      data:
        action === "authorize"
          ? { status: "AUTHORIZED", authorizedById: userId, decidedAt: new Date(), resolution }
          : action === "reject"
            ? { status: "REJECTED", authorizedById: userId, decidedAt: new Date(), resolution }
            : { status: "COMPLETED", finalizedById: userId, finalizedAt: new Date(), resolution },
    });
    await writeAudit(tx, {
      userId,
      action: action.toUpperCase(),
      module: "DISPOSALS",
      entity: "Disposal",
      recordId: id,
      previousValues: record,
      newValues: saved,
      reason: resolution,
    });
    return saved;
  });

export const createPhysicalInventory = (input: any, userId: string) =>
  prisma.$transaction(async (tx) => {
    const [warehouse, department, location] = await Promise.all([
      input.warehouseId
        ? tx.warehouse.findFirst({ where: { id: input.warehouseId, active: true, deletedAt: null } })
        : null,
      input.departmentId
        ? tx.department.findFirst({ where: { id: input.departmentId, active: true, deletedAt: null } })
        : null,
      input.locationId
        ? tx.location.findFirst({ where: { id: input.locationId, active: true, deletedAt: null } })
        : null,
    ]);
    if (input.warehouseId && !warehouse)
      throw new AppError(422, "INVALID_WAREHOUSE", "La bodega seleccionada no está activa");
    if (input.departmentId && !department)
      throw new AppError(422, "INVALID_DEPARTMENT", "La dependencia seleccionada no está activa");
    if (input.locationId && !location)
      throw new AppError(422, "INVALID_LOCATION", "La ubicación seleccionada no está activa");
    if (warehouse && location?.warehouseId && location.warehouseId !== warehouse.id)
      throw new AppError(422, "LOCATION_WAREHOUSE_MISMATCH", "La ubicación no pertenece a la bodega");
    const scope = {
      ...(input.warehouseId ? { warehouseId: input.warehouseId } : {}),
      ...(input.departmentId ? { departmentId: input.departmentId } : {}),
      ...(input.locationId ? { locationId: input.locationId } : {}),
    };
    const [assets, supplies] = await Promise.all([
      tx.asset.findMany({ where: { ...scope, deletedAt: null, administrativeStatus: { not: "DISPOSED" } } }),
      tx.supply.findMany({ where: { ...scope, deletedAt: null, active: true } }),
    ]);
    const code = await nextCode(tx, "INV");
    const inventory = await tx.physicalInventory.create({
      data: {
        ...input,
        code,
        responsibleId: userId,
        status: "IN_PROGRESS",
        items: {
          create: [
            ...assets.map((asset) => ({ assetId: asset.id, expectedQuantity: 1, countedQuantity: 0 })),
            ...supplies.map((supply) => ({
              supplyId: supply.id,
              expectedQuantity: supply.stock,
              countedQuantity: 0,
            })),
          ],
        },
      },
      include: { items: { include: { asset: true, supply: true } } },
    });
    await writeAudit(tx, {
      userId,
      action: "CREATE",
      module: "AUDITS",
      entity: "PhysicalInventory",
      recordId: inventory.id,
      newValues: inventory,
    });
    return inventory;
  });

export const closePhysicalInventory = (id: string, userId: string) =>
  prisma.$transaction(
    async (tx) => {
      const inventory = await tx.physicalInventory.findUnique({
        where: { id },
        include: { items: { include: { asset: true, supply: true } } },
      });
      if (!inventory || inventory.status !== "PENDING_AUTHORIZATION")
        throw new AppError(409, "INVALID_STATE", "El inventario no está pendiente de autorización");
      if (inventory.responsibleId === userId)
        throw new AppError(
          409,
          "SEPARATION_OF_DUTIES",
          "El responsable del conteo no puede autorizar sus propios ajustes",
        );
      for (const item of inventory.items) {
        if (item.supply && !item.countedQuantity.equals(item.expectedQuantity)) {
          const difference = item.countedQuantity.minus(item.supply.stock);
          await tx.supply.update({
            where: { id: item.supply.id, version: item.supply.version },
            data: { stock: item.countedQuantity, version: { increment: 1 } },
          });
          await tx.inventoryMovement.create({
            data: {
              type: "ADJUSTMENT",
              supplyId: item.supply.id,
              quantity: difference,
              previousBalance: item.supply.stock,
              newBalance: item.countedQuantity,
              reason: `Ajuste autorizado por inventario físico ${inventory.code}`,
              referenceType: "PhysicalInventory",
              referenceId: inventory.id,
              performedById: inventory.responsibleId,
              authorizedById: userId,
              originDepartmentId: item.supply.departmentId,
            },
          });
        }
        if (
          item.asset &&
          item.expectedQuantity.greaterThan(0) &&
          item.countedQuantity.equals(0) &&
          ["AVAILABLE", "RESERVED", "ASSIGNED", "IN_REVIEW", "DAMAGED"].includes(
            item.asset.administrativeStatus,
          )
        ) {
          await tx.asset.update({
            where: { id: item.asset.id, version: item.asset.version },
            data: { administrativeStatus: "LOST", version: { increment: 1 } },
          });
          await tx.inventoryMovement.create({
            data: {
              type: "ADJUSTMENT",
              assetId: item.asset.id,
              quantity: -1,
              origin: item.asset.locationId,
              destination: "No localizado",
              reason: `Bien no localizado en inventario físico ${inventory.code}`,
              referenceType: "PhysicalInventory",
              referenceId: inventory.id,
              performedById: inventory.responsibleId,
              authorizedById: userId,
              originDepartmentId: item.asset.departmentId,
            },
          });
        }
      }
      const saved = await tx.physicalInventory.update({
        where: { id, status: "PENDING_AUTHORIZATION" },
        data: { status: "CLOSED", authorizedById: userId, closedAt: new Date() },
      });
      await writeAudit(tx, {
        userId,
        action: "CLOSE_AND_ADJUST",
        module: "AUDITS",
        entity: "PhysicalInventory",
        recordId: id,
        previousValues: inventory,
        newValues: saved,
      });
      return saved;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
