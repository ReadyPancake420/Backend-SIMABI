import { z } from "zod";

const quantity = z.coerce.number().min(0).max(1_000_000_000);

const assetSpec = z.object({
  serialNumber: z
    .string()
    .trim()
    .max(160)
    .optional()
    .nullable()
    .transform((value) => value || null),
  brand: z.string().trim().max(120).optional().nullable(),
  model: z.string().trim().max(120).optional().nullable(),
  features: z.string().trim().max(5000).optional().nullable(),
  condition: z.enum(["NEW", "GOOD", "FAIR", "BAD", "UNSERVICEABLE"]).default("NEW"),
});

export const entrySchema = z
  .object({
    purchaseId: z.string().uuid(),
    warehouseId: z.string().uuid(),
    receivedAt: z.coerce.date(),
    observations: z.string().trim().max(5000).optional().nullable(),
    details: z
      .array(
        z.object({
          purchaseDetailId: z.string().uuid(),
          locationId: z.string().uuid(),
          acceptedQuantity: quantity,
          damagedQuantity: quantity.default(0),
          rejectedQuantity: quantity.default(0),
          missingQuantity: quantity.default(0),
          observations: z.string().trim().max(5000).optional().nullable(),
          assetSpecs: z.array(assetSpec).default([]),
        }),
      )
      .min(1),
  })
  .refine((entry) => entry.receivedAt <= new Date(), {
    path: ["receivedAt"],
    message: "La fecha de recepción no puede estar en el futuro",
  });

export const inventoryQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().max(100).optional(),
  search: z.string().trim().max(120).optional(),
  status: z
    .enum([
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
    ])
    .optional(),
  categoryId: z.string().uuid().optional(),
  warehouseId: z.string().uuid().optional(),
  locationId: z.string().uuid().optional(),
  departmentId: z.string().uuid().optional(),
  employeeId: z.string().uuid().optional(),
});

export const supplyQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().max(100).optional(),
  search: z.string().trim().max(120).optional(),
  categoryId: z.string().uuid().optional(),
  warehouseId: z.string().uuid().optional(),
  locationId: z.string().uuid().optional(),
  departmentId: z.string().uuid().optional(),
  lowStock: z.enum(["true", "false"]).optional(),
});

export const adjustmentSchema = z.object({
  supplyId: z.string().uuid(),
  quantity: z.coerce.number().refine((value) => value !== 0, "El ajuste no puede ser cero"),
  reason: z.string().trim().min(10).max(700),
  authorizedById: z.string().uuid(),
});

export const entryQuerySchema = z
  .object({
    page: z.coerce.number().int().positive().optional(),
    pageSize: z.coerce.number().int().positive().max(100).optional(),
    status: z.enum(["DRAFT", "CONFIRMED", "CANCELLED"]).optional(),
    purchaseId: z.string().uuid().optional(),
    warehouseId: z.string().uuid().optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
  })
  .refine((query) => !query.from || !query.to || query.from <= query.to, {
    path: ["to"],
    message: "La fecha final debe ser posterior a la inicial",
  });

export const assetUpdateSchema = z.object({
  name: z.string().trim().min(2).max(220).optional(),
  description: z.string().trim().max(5000).optional().nullable(),
  serialNumber: z
    .string()
    .trim()
    .max(160)
    .optional()
    .nullable()
    .transform((value) => value || null),
  model: z.string().trim().max(120).optional().nullable(),
  features: z.string().trim().max(5000).optional().nullable(),
  categoryId: z.string().uuid().optional(),
  brandId: z.string().uuid().optional().nullable(),
  physicalCondition: z.enum(["NEW", "GOOD", "FAIR", "BAD", "UNSERVICEABLE"]).optional(),
  observations: z.string().trim().max(5000).optional().nullable(),
  version: z.number().int().min(0),
});

export const supplyUpdateSchema = z.object({
  name: z.string().trim().min(2).max(220).optional(),
  description: z.string().trim().max(5000).optional().nullable(),
  categoryId: z.string().uuid().optional(),
  unitId: z.string().uuid().optional(),
  minimumStock: z.coerce.number().min(0).optional(),
  locationId: z.string().uuid().optional(),
  active: z.boolean().optional(),
  version: z.number().int().min(0),
});

export const reasonSchema = z.object({ reason: z.string().trim().min(10).max(700) });
export const movementQuerySchema = z
  .object({
    page: z.coerce.number().int().positive().optional(),
    pageSize: z.coerce.number().int().positive().max(100).optional(),
    search: z.string().trim().max(120).optional(),
    type: z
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
    assetId: z.string().uuid().optional(),
    supplyId: z.string().uuid().optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
  })
  .refine((value) => !value.from || !value.to || value.from <= value.to, {
    path: ["to"],
    message: "La fecha final debe ser posterior a la inicial",
  });
