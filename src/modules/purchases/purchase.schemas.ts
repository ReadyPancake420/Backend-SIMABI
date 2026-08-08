import { z } from "zod";

const decimal = z.union([z.number(), z.string()]).transform((value, context) => {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Debe ser mayor que cero" });
    return z.NEVER;
  }
  return number;
});

const detail = z.object({
  sku: z.string().trim().min(1).max(60),
  name: z.string().trim().min(2).max(220),
  description: z.string().trim().max(5000).optional().nullable(),
  itemKind: z.enum(["ASSET", "SUPPLY"]),
  categoryId: z.string().uuid(),
  brandId: z.string().uuid().optional().nullable(),
  unitId: z.string().uuid(),
  quantity: decimal,
  unitPrice: decimal,
  taxRate: z.coerce.number().min(0).max(1).default(0),
  observations: z.string().trim().max(5000).optional().nullable(),
});

const purchaseBase = z.object({
  supplierId: z.string().uuid(),
  invoiceNumber: z.string().trim().toUpperCase().min(1).max(100),
  invoiceSeries: z
    .string()
    .trim()
    .toUpperCase()
    .max(60)
    .optional()
    .nullable()
    .transform((value) => value ?? ""),
  invoiceDate: z.coerce.date(),
  npg: z.string().trim().toUpperCase().min(1).max(100),
  purchaseDate: z.coerce.date(),
  description: z.string().trim().max(500).optional().nullable(),
  observations: z.string().trim().max(5000).optional().nullable(),
  fundingSource: z.string().trim().max(180).optional().nullable(),
  details: z.array(detail).min(1).max(500),
});

const checkDetails = (value: z.infer<typeof purchaseBase>, context: z.RefinementCtx) => {
  const endOfToday = new Date();
  endOfToday.setHours(23, 59, 59, 999);
  if (value.invoiceDate > endOfToday)
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["invoiceDate"],
      message: "La fecha de factura no puede estar en el futuro",
    });
  if (value.purchaseDate > endOfToday)
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["purchaseDate"],
      message: "La fecha de compra no puede estar en el futuro",
    });
  const skus = new Set<string>();
  value.details.forEach((line, index) => {
    const sku = line.sku.toLowerCase();
    if (skus.has(sku))
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["details", index, "sku"],
        message: "El SKU está repetido dentro de la adquisición",
      });
    skus.add(sku);
    if (line.itemKind === "ASSET" && !Number.isInteger(line.quantity))
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["details", index, "quantity"],
        message: "La cantidad de bienes individuales debe ser entera",
      });
  });
};

export const purchaseSchema = purchaseBase.superRefine(checkDetails);
export const purchaseUpdateSchema = purchaseBase
  .extend({ version: z.number().int().positive() })
  .superRefine(checkDetails);
export const cancelSchema = z.object({ reason: z.string().trim().min(10).max(5000) });
export const purchaseQuerySchema = z
  .object({
    page: z.coerce.number().int().positive().optional(),
    pageSize: z.coerce.number().int().positive().max(100).optional(),
    search: z.string().trim().max(100).optional(),
    status: z
      .enum(["DRAFT", "REGISTERED", "CONFIRMED", "PARTIALLY_ENTERED", "ENTERED", "CANCELLED"])
      .optional(),
    supplierId: z.string().uuid().optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
  })
  .refine((value) => !(value.from && value.to) || value.from <= value.to, {
    path: ["to"],
    message: "La fecha final debe ser posterior a la inicial",
  });
