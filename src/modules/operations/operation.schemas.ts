import { z } from "zod";

const observation = z.string().trim().max(5000).optional().nullable();
const condition = z.enum(["NEW", "GOOD", "FAIR", "BAD", "UNSERVICEABLE"]);

export const deliverySchema = z
  .object({
    departmentId: z.string().uuid(),
    employeeId: z.string().uuid().optional().nullable(),
    destinationLocationId: z.string().uuid(),
    recipientName: z.string().trim().min(2).max(180),
    deliveredAt: z.coerce.date(),
    observations: observation,
    items: z
      .array(
        z
          .object({
            assetId: z.string().uuid().optional(),
            supplyId: z.string().uuid().optional(),
            quantity: z.coerce.number().positive(),
            observations: z.string().max(500).optional().nullable(),
          })
          .refine(
            (row) => Boolean(row.assetId) !== Boolean(row.supplyId),
            "Indique un bien o un suministro, no ambos",
          ),
      )
      .min(1),
  })
  .refine((value) => value.deliveredAt <= new Date(), {
    path: ["deliveredAt"],
    message: "La fecha de entrega no puede estar en el futuro",
  });

export const returnSchema = z.object({
  deliveryItemId: z.string().uuid(),
  quantity: z.coerce.number().positive(),
  physicalCondition: condition.optional(),
  destination: z.enum(["AVAILABLE", "REVIEW", "MAINTENANCE", "DISPOSAL_PROCESS"]),
  reason: z.string().trim().min(2).max(180),
  observations: observation,
});

export const transferSchema = z.object({
  assetId: z.string().uuid(),
  destinationDepartmentId: z.string().uuid().optional().nullable(),
  newEmployeeId: z.string().uuid().optional().nullable(),
  destinationLocationId: z.string().uuid(),
  reason: z.string().trim().min(10).max(700),
});

export const decisionSchema = z.object({ reason: z.string().trim().min(10).max(5000) });

export const loanSchema = z
  .object({
    assetId: z.string().uuid(),
    employeeId: z.string().uuid(),
    deliveredAt: z.coerce.date(),
    dueAt: z.coerce.date(),
    conditionOut: condition,
    observations: observation,
  })
  .refine((value) => value.dueAt > value.deliveredAt, {
    path: ["dueAt"],
    message: "La devolución prevista debe ser posterior a la entrega",
  })
  .refine((value) => value.deliveredAt <= new Date(), {
    path: ["deliveredAt"],
    message: "La fecha de préstamo no puede estar en el futuro",
  });
export const loanReturnSchema = z.object({
  conditionIn: condition,
  incident: observation,
  observations: observation,
});

export const maintenanceSchema = z.object({
  assetId: z.string().uuid(),
  type: z.string().trim().min(2).max(100),
  failure: z.string().trim().min(5).max(5000),
  supplierId: z.string().uuid().optional().nullable(),
  technician: z.string().trim().max(180).optional().nullable(),
  estimatedCost: z.coerce.number().min(0).default(0),
  sentAt: z.coerce.date(),
  estimatedReturn: z.coerce.date().optional().nullable(),
});
export const maintenanceCompleteSchema = z.object({
  diagnosis: z.string().trim().min(3).max(5000),
  repair: z.string().trim().min(3).max(5000),
  result: z.string().trim().min(3).max(5000),
  finalCost: z.coerce.number().min(0),
  returnedAt: z.coerce.date(),
  physicalCondition: condition,
  operational: z.boolean(),
});

export const disposalSchema = z.object({
  assetId: z.string().uuid(),
  reason: z.string().trim().min(2).max(180),
  description: z.string().trim().min(10).max(5000),
  physicalCondition: condition,
  observations: observation,
});
export const disposalDecisionSchema = z.object({ resolution: z.string().trim().min(5).max(5000) });

export const physicalInventorySchema = z
  .object({
    warehouseId: z.string().uuid().optional().nullable(),
    departmentId: z.string().uuid().optional().nullable(),
    locationId: z.string().uuid().optional().nullable(),
    scheduledAt: z.coerce.date(),
    observations: observation,
  })
  .refine(
    (value) => Boolean(value.warehouseId || value.departmentId || value.locationId),
    "Seleccione al menos un ámbito",
  )
  .refine((value) => value.scheduledAt <= new Date(), {
    path: ["scheduledAt"],
    message: "La jornada debe iniciarse en la fecha actual o una fecha anterior",
  });
export const inventoryCountSchema = z.object({
  countedQuantity: z.coerce.number().min(0),
  condition: condition.optional().nullable(),
  observations: observation,
});

export const unexpectedInventoryItemSchema = z
  .object({
    assetId: z.string().uuid().optional().nullable(),
    supplyId: z.string().uuid().optional().nullable(),
    unexpectedCode: z.string().trim().min(2).max(120),
    unexpectedDescription: z.string().trim().min(3).max(500),
    countedQuantity: z.coerce.number().positive(),
    condition: condition.optional().nullable(),
    observations: observation,
  })
  .refine((value) => !(value.assetId && value.supplyId), {
    message: "Un hallazgo inesperado no puede ser bien y suministro a la vez",
  });
