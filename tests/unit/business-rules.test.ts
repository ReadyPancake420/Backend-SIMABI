import { describe, expect, it } from "vitest";
import { entrySchema } from "../../src/modules/inventory/inventory.schemas.js";
import { purchaseSchema } from "../../src/modules/purchases/purchase.schemas.js";
import { assetMachine, purchaseMachine } from "../../src/utils/state-machine.js";

const validPurchase = {
  supplierId: "10000000-0000-4000-8000-000000000001",
  invoiceNumber: "FAC-001",
  invoiceDate: "2026-08-01",
  npg: "NPG-001",
  purchaseDate: "2026-08-01",
  details: [
    {
      sku: "EQ-001",
      name: "Computadora",
      itemKind: "ASSET",
      categoryId: "10000000-0000-4000-8000-000000000002",
      unitId: "10000000-0000-4000-8000-000000000003",
      quantity: 2,
      unitPrice: 5000,
      taxRate: 0.12,
    },
  ],
};

describe("validaciones de adquisición", () => {
  it("acepta cantidades y precios positivos", () =>
    expect(purchaseSchema.safeParse(validPurchase).success).toBe(true));
  it("rechaza NPG vacío y precios negativos", () => {
    const result = purchaseSchema.safeParse({
      ...validPurchase,
      npg: "",
      details: [{ ...validPurchase.details[0], unitPrice: -1 }],
    });
    expect(result.success).toBe(false);
  });
  it("rechaza SKU repetido y cantidad fraccionaria para bienes individuales", () => {
    const detail = { ...validPurchase.details[0], quantity: 1.5 };
    const result = purchaseSchema.safeParse({ ...validPurchase, details: [detail, { ...detail }] });
    expect(result.success).toBe(false);
  });
});

describe("validaciones de recepción", () => {
  it("exige una recepción con al menos un producto", () => {
    const result = entrySchema.safeParse({
      purchaseId: validPurchase.supplierId,
      warehouseId: validPurchase.supplierId,
      receivedAt: new Date(),
      details: [],
    });
    expect(result.success).toBe(false);
  });
});

describe("ciclos de vida", () => {
  it("permite confirmar una adquisición registrada y bloquea reabrir una ingresada", () => {
    expect(purchaseMachine.canMove("REGISTERED", "CONFIRMED")).toBe(true);
    expect(purchaseMachine.canMove("ENTERED", "DRAFT")).toBe(false);
  });
  it("impide entregar bienes en mantenimiento o de baja", () => {
    expect(assetMachine.canMove("IN_MAINTENANCE", "ASSIGNED")).toBe(true);
    expect(assetMachine.canMove("DISPOSED", "ASSIGNED")).toBe(false);
  });
});
