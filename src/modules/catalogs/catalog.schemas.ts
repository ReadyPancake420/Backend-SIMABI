import { z } from "zod";

const optionalText = (max: number) => z.string().trim().max(max).optional().nullable();
const optionalIdentifier = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((value) => value || null);
const base = { active: z.boolean().optional() };

export const catalogSchemas = {
  departments: z.object({
    code: z.string().trim().min(1).max(30),
    name: z.string().trim().min(2).max(180),
    description: optionalText(500),
    managerId: z.string().uuid().optional().nullable(),
    location: optionalText(250),
    phone: optionalText(40),
    email: z.string().email().optional().nullable(),
    ...base,
  }),
  employees: z.object({
    code: z.string().trim().min(1).max(40),
    firstName: z.string().trim().min(2).max(100),
    lastName: z.string().trim().min(2).max(100),
    dpi: optionalIdentifier(20),
    position: z.string().trim().min(2).max(150),
    departmentId: z.string().uuid(),
    email: z.string().email().optional().nullable(),
    phone: optionalText(40),
    ...base,
  }),
  suppliers: z.object({
    nit: z.string().trim().toUpperCase().min(2).max(30),
    tradeName: z.string().trim().min(2).max(180),
    legalName: z.string().trim().min(2).max(220),
    address: optionalText(350),
    phone: optionalText(40),
    email: z.string().email().optional().nullable(),
    contact: optionalText(180),
    observations: optionalText(5000),
    ...base,
  }),
  categories: z.object({
    code: z.string().trim().min(1).max(40),
    name: z.string().trim().min(2).max(160),
    description: optionalText(500),
    parentId: z.string().uuid().optional().nullable(),
    sortOrder: z.number().int().min(0).optional(),
    ...base,
  }),
  brands: z.object({
    name: z.string().trim().min(1).max(120),
    sortOrder: z.number().int().min(0).optional(),
    ...base,
  }),
  units: z.object({
    code: z.string().trim().min(1).max(20),
    name: z.string().trim().min(1).max(100),
    symbol: z.string().trim().min(1).max(20),
    sortOrder: z.number().int().min(0).optional(),
    ...base,
  }),
  warehouses: z.object({
    code: z.string().trim().min(1).max(30),
    name: z.string().trim().min(2).max(160),
    description: optionalText(500),
    responsible: optionalText(180),
    ...base,
  }),
  locations: z.object({
    code: z.string().trim().min(1).max(40),
    name: z.string().trim().min(2).max(180),
    description: optionalText(500),
    warehouseId: z.string().uuid().optional().nullable(),
    sortOrder: z.number().int().min(0).optional(),
    ...base,
  }),
} as const;

export const catalogQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().max(100).optional(),
  search: z.string().trim().max(100).optional(),
  active: z.enum(["true", "false"]).optional(),
  includeInactive: z.enum(["true", "false"]).optional(),
});
