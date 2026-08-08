import { Prisma } from "@prisma/client";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  requireAllPermissions,
  requirePasswordChanged,
  requirePermission,
} from "../../src/middlewares/auth.js";
import { entrySchema } from "../../src/modules/inventory/inventory.schemas.js";
import { deliverySchema } from "../../src/modules/operations/operation.schemas.js";
import {
  allDeliveryItemsReturned,
  effectiveLoanStatus,
  returnDestinationAssetStatus,
} from "../../src/modules/operations/operation.rules.js";
import { assertFileSignature } from "../../src/utils/file-validation.js";
import { writeAudit } from "../../src/services/audit.service.js";
import { withRequestContext } from "../../src/services/request-context.js";

const uuid = "10000000-0000-4000-8000-000000000001";

describe("regresiones detectadas por la auditoría", () => {
  it("no marca una entrega completa mientras otro detalle siga pendiente", () => {
    expect(
      allDeliveryItemsReturned([
        { quantity: new Prisma.Decimal(1), returnedQuantity: new Prisma.Decimal(1) },
        { quantity: new Prisma.Decimal(5), returnedQuantity: new Prisma.Decimal(2) },
      ]),
    ).toBe(false);
  });

  it("marca vencido un préstamo activo sin necesitar una escritura durante GET", () => {
    expect(effectiveLoanStatus("ACTIVE", new Date("2026-01-01"), new Date("2026-01-02"))).toBe("OVERDUE");
  });

  it("no omite los expedientes de mantenimiento o baja al devolver un bien", () => {
    expect(returnDestinationAssetStatus("MAINTENANCE")).toBe("IN_REVIEW");
    expect(returnDestinationAssetStatus("DISPOSAL_PROCESS")).toBe("IN_REVIEW");
    expect(returnDestinationAssetStatus("AVAILABLE")).toBe("AVAILABLE");
  });

  it("exige ubicación física de destino en una entrega", () => {
    const result = deliverySchema.safeParse({
      departmentId: uuid,
      recipientName: "María López",
      deliveredAt: new Date(),
      items: [{ assetId: uuid, quantity: 1 }],
    });
    expect(result.success).toBe(false);
  });

  it("permite documentar una recepción compuesta únicamente por faltantes", () => {
    const result = entrySchema.safeParse({
      purchaseId: uuid,
      warehouseId: uuid,
      receivedAt: new Date(),
      details: [
        {
          purchaseDetailId: uuid,
          locationId: uuid,
          acceptedQuantity: 0,
          missingQuantity: 3,
        },
      ],
    });
    expect(result.success).toBe(true);
  });

  it("rechaza archivos cuyo contenido no coincide con el MIME", () => {
    expect(() => assertFileSignature(Buffer.from("no es pdf"), "application/pdf")).toThrow();
    expect(() => assertFileSignature(Buffer.from("%PDF-1.7"), "application/pdf")).not.toThrow();
  });

  it("rechaza un ZIP genérico presentado como documento Office", () => {
    expect(() =>
      assertFileSignature(
        Buffer.from([0x50, 0x4b, 0x03, 0x04, ...Buffer.from("archivo.txt")]),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ),
    ).toThrow();
  });

  it("incluye restricciones e inmutabilidad en la migración inicial", () => {
    const migration = readFileSync(
      "prisma/migrations/202608010002_integrity_hardening/migration.sql",
      "utf8",
    );
    expect(migration).toContain("purchase_details_positive_values");
    expect(migration).toContain("loans_cancellation_trace");
    expect(migration).toContain("audit_logs_immutable");
    expect(migration).toContain("inventory_movements_immutable");
  });
});

describe("composición de permisos", () => {
  const run = (middleware: ReturnType<typeof requirePermission>, permissions: string[]) => {
    let error: unknown;
    middleware(
      {
        auth: {
          permissions,
          roles: [],
          userId: uuid,
          sessionId: uuid,
          departmentId: null,
          mustChangePassword: false,
        },
      } as never,
      {} as never,
      (nextError?: unknown) => {
        error = nextError;
      },
    );
    return error;
  };

  it("mantiene alternativas OR para catálogos", () => {
    expect(run(requirePermission("employees.view", "catalogs.view"), ["catalogs.view"])).toBeUndefined();
  });

  it("requiere todos los permisos en acciones que asignan roles", () => {
    expect(run(requireAllPermissions("users.create", "roles.manage"), ["users.create"])).toBeDefined();
    expect(
      run(requireAllPermissions("users.create", "roles.manage"), ["users.create", "roles.manage"]),
    ).toBeUndefined();
  });
});

describe("contraseña temporal", () => {
  it("bloquea módulos de negocio hasta que el usuario cambie su clave", () => {
    let error: unknown;
    requirePasswordChanged(
      { auth: { mustChangePassword: true } } as never,
      {} as never,
      (nextError?: unknown) => {
        error = nextError;
      },
    );
    expect(error).toMatchObject({ code: "PASSWORD_CHANGE_REQUIRED", statusCode: 403 });
  });
});

describe("contexto de trazabilidad", () => {
  it("completa IP y agente de usuario en todas las escrituras de bitácora", async () => {
    const create = vi.fn().mockResolvedValue({ id: uuid });
    await withRequestContext({ ipAddress: "192.0.2.10", userAgent: "SIMABI-Test" }, async () =>
      writeAudit({ auditLog: { create } } as never, {
        action: "CREATE",
        module: "TEST",
        entity: "Record",
      }),
    );
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ ipAddress: "192.0.2.10", userAgent: "SIMABI-Test" }),
      }),
    );
  });
});
