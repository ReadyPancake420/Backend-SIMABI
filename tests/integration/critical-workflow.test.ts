import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { prisma } from "../../src/config/prisma.js";
import { confirmEntry, createEntry } from "../../src/modules/inventory/inventory.service.js";
import {
  authorizeMaintenance,
  completeMaintenance,
  confirmDelivery,
  createLoan,
  createDelivery,
  createTransfer,
  decideDisposal,
  decideTransfer,
  requestDisposal,
  requestMaintenance,
  returnDeliveryItem,
  returnLoan,
  startMaintenance,
  submitDelivery,
} from "../../src/modules/operations/operation.service.js";
import { createPurchase, movePurchase } from "../../src/modules/purchases/purchase.service.js";

const url = process.env.TEST_DATABASE_URL;
const safeTestDatabase = Boolean(url && /(_test|test_)/i.test(url));

describe.skipIf(!safeTestDatabase)("flujo transaccional crítico", () => {
  it("recorre el ciclo completo del bien sin perder estado, segregación ni kardex", async () => {
    const stamp = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const user = await prisma.user.create({
      data: {
        firstName: "Prueba",
        lastName: "Integración",
        username: `test-${stamp}`.slice(0, 80),
        email: `test-${stamp}@example.invalid`,
        passwordHash: "not-used-in-service-tests",
      },
    });
    const authorizer = await prisma.user.create({
      data: {
        firstName: "Autoriza",
        lastName: "Integración",
        username: `auth-${stamp}`.slice(0, 80),
        email: `auth-${stamp}@example.invalid`,
        passwordHash: "not-used-in-service-tests",
      },
    });
    const department = await prisma.department.create({
      data: { code: `D-${stamp}`.slice(0, 30), name: `Dependencia ${stamp}` },
    });
    const employee = await prisma.employee.create({
      data: {
        code: `E-${stamp}`.slice(0, 40),
        firstName: "Persona",
        lastName: "Receptora",
        position: "Técnico",
        departmentId: department.id,
      },
    });
    const supplier = await prisma.supplier.create({
      data: {
        nit: `NIT-${stamp}`.slice(0, 30),
        tradeName: `Proveedor ${stamp}`,
        legalName: `Proveedor de prueba ${stamp}`,
      },
    });
    const category = await prisma.category.create({
      data: { code: `C-${stamp}`.slice(0, 40), name: `Categoría ${stamp}` },
    });
    const unit = await prisma.unit.create({
      data: { code: `U-${stamp}`.slice(0, 20), name: `Unidad ${stamp}`, symbol: "u" },
    });
    const warehouse = await prisma.warehouse.create({
      data: { code: `B-${stamp}`.slice(0, 30), name: `Bodega ${stamp}` },
    });
    const location = await prisma.location.create({
      data: {
        code: `L-${stamp}`.slice(0, 40),
        name: `Ubicación ${stamp}`,
        warehouseId: warehouse.id,
      },
    });

    const purchase = await createPurchase(
      {
        supplierId: supplier.id,
        invoiceNumber: `FAC-${stamp}`.slice(0, 100),
        invoiceSeries: "A",
        invoiceDate: new Date(),
        npg: `NPG-${stamp}`.slice(0, 100),
        purchaseDate: new Date(),
        details: [
          {
            sku: `SKU-${stamp}`.slice(0, 60),
            name: "Bien de integración",
            itemKind: "ASSET",
            categoryId: category.id,
            unitId: unit.id,
            quantity: 1,
            unitPrice: 100,
            taxRate: 0.12,
          },
        ],
      },
      { userId: user.id },
    );
    await movePurchase(purchase.id, "REGISTERED", user.id);
    await movePurchase(purchase.id, "CONFIRMED", user.id);

    const entry = await createEntry(
      {
        purchaseId: purchase.id,
        warehouseId: warehouse.id,
        receivedAt: new Date(),
        details: [
          {
            purchaseDetailId: purchase.details[0]!.id,
            locationId: location.id,
            acceptedQuantity: 1,
            damagedQuantity: 0,
            rejectedQuantity: 0,
            missingQuantity: 0,
            assetSpecs: [
              {
                serialNumber: `SER-${stamp}`,
                condition: "NEW",
              },
            ],
          },
        ],
      },
      user.id,
    );
    const confirmed = await confirmEntry(entry.id, user.id);
    const asset = confirmed.createdAssets[0]!;

    const delivery = await createDelivery(
      {
        departmentId: department.id,
        employeeId: employee.id,
        destinationLocationId: location.id,
        recipientName: "Persona Receptora",
        deliveredAt: new Date(),
        items: [{ assetId: asset.id, quantity: 1 }],
      },
      user.id,
    );
    await submitDelivery(delivery.id, user.id);
    const delivered = await confirmDelivery(delivery.id, user.id);
    await returnDeliveryItem(
      delivery.id,
      {
        deliveryItemId: delivered.items[0]!.id,
        quantity: 1,
        physicalCondition: "GOOD",
        destination: "AVAILABLE",
        reason: "Fin de asignación de prueba",
      },
      user.id,
    );

    const transfer = await createTransfer(
      {
        assetId: asset.id,
        destinationDepartmentId: department.id,
        newEmployeeId: employee.id,
        destinationLocationId: location.id,
        reason: "Asignación institucional de prueba",
      },
      user.id,
    );
    await decideTransfer(transfer.id, "authorize", authorizer.id, "Traslado verificado");
    await decideTransfer(transfer.id, "complete", user.id);

    const sentAt = new Date(Date.now() - 1_000);
    const maintenance = await requestMaintenance(
      {
        assetId: asset.id,
        type: "Correctivo",
        failure: "Falla controlada de integración",
        technician: "Taller de prueba",
        estimatedCost: 25,
        sentAt,
        estimatedReturn: new Date(Date.now() + 86_400_000),
      },
      user.id,
    );
    await authorizeMaintenance(maintenance.id, authorizer.id);
    await startMaintenance(maintenance.id, user.id);
    await completeMaintenance(
      maintenance.id,
      {
        diagnosis: "Diagnóstico de integración",
        repair: "Reparación de integración",
        result: "Bien operativo",
        finalCost: 25,
        returnedAt: new Date(),
        physicalCondition: "GOOD",
        operational: true,
      },
      user.id,
    );

    const releaseTransfer = await createTransfer(
      {
        assetId: asset.id,
        destinationDepartmentId: null,
        newEmployeeId: null,
        destinationLocationId: location.id,
        reason: "Retorno formal a disponibilidad de bodega",
      },
      user.id,
    );
    await decideTransfer(releaseTransfer.id, "authorize", authorizer.id, "Retorno verificado");
    await decideTransfer(releaseTransfer.id, "complete", user.id);

    const loan = await createLoan(
      {
        assetId: asset.id,
        employeeId: employee.id,
        deliveredAt: new Date(),
        dueAt: new Date(Date.now() + 86_400_000),
        conditionOut: "GOOD",
      },
      user.id,
    );
    await returnLoan(loan.id, { conditionIn: "GOOD", observations: "Sin incidencias" }, user.id);

    const disposal = await requestDisposal(
      {
        assetId: asset.id,
        reason: "OBSOLESCENCE",
        description: "Baja controlada para validar el flujo integral",
        physicalCondition: "GOOD",
      },
      user.id,
    );
    await decideDisposal(disposal.id, "authorize", "Expediente aprobado", authorizer.id);
    await decideDisposal(disposal.id, "complete", "Acta de baja emitida", user.id);

    const [finalAsset, finalPurchase, movements] = await Promise.all([
      prisma.asset.findUniqueOrThrow({ where: { id: asset.id } }),
      prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id } }),
      prisma.inventoryMovement.count({ where: { assetId: asset.id } }),
    ]);
    expect(finalAsset.administrativeStatus).toBe("DISPOSED");
    expect(finalAsset.responsibleEmployeeId).toBeNull();
    expect(finalPurchase.status).toBe("ENTERED");
    expect(movements).toBe(10);
  }, 30_000);
});
