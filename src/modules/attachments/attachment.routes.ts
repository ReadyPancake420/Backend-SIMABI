import { readFile, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { Router, type Request } from "express";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { isDepartmentHead, requirePermission } from "../../middlewares/auth.js";
import { upload, uploadRoot } from "../../middlewares/upload.js";
import { writeAudit } from "../../services/audit.service.js";
import { AppError } from "../../utils/app-error.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { uuidParam } from "../../middlewares/validate.js";
import { created, ok } from "../../utils/response.js";
import { sha256 } from "../../utils/security.js";
import { assertFileSignature, safeOriginalName } from "../../utils/file-validation.js";

const metaSchema = z.object({
  entityType: z.enum([
    "Purchase",
    "SupplierReturn",
    "InventoryEntry",
    "Delivery",
    "Transfer",
    "ReturnRecord",
    "Loan",
    "MaintenanceRecord",
    "Disposal",
    "PhysicalInventory",
  ]),
  entityId: z.string().uuid(),
  kind: z.enum([
    "INVOICE",
    "NPG",
    "PURCHASE_ORDER",
    "PHOTO",
    "DELIVERY_RECORD",
    "RETURN_RECORD",
    "MAINTENANCE_REPORT",
    "DISPOSAL_RECORD",
    "AUDIT_EVIDENCE",
    "OTHER",
  ]),
  replaceId: z.string().uuid().optional(),
});

export const attachmentRouter = Router();
attachmentRouter.param("id", uuidParam);

type EntityType = z.infer<typeof metaSchema>["entityType"];

const entityPermission: Record<EntityType, string> = {
  Purchase: "purchases.view",
  SupplierReturn: "supplier-returns.view",
  InventoryEntry: "entries.view",
  Delivery: "deliveries.view",
  Transfer: "transfers.view",
  ReturnRecord: "returns.view",
  Loan: "loans.view",
  MaintenanceRecord: "maintenance.view",
  Disposal: "disposals.view",
  PhysicalInventory: "audits.view",
};

const assertEntityAccess = async (req: Request, entityType: EntityType, entityId: string) => {
  const granted = req.auth!.permissions;
  if (!granted.includes("*") && !granted.includes(entityPermission[entityType]))
    throw new AppError(403, "FORBIDDEN", "No tiene acceso al expediente relacionado");
  let departments: Array<string | null> | null = null;
  let exists = false;
  switch (entityType) {
    case "Purchase":
      exists = Boolean(await prisma.purchase.findUnique({ where: { id: entityId }, select: { id: true } }));
      break;
    case "SupplierReturn":
      exists = Boolean(
        await prisma.supplierReturn.findUnique({ where: { id: entityId }, select: { id: true } }),
      );
      break;
    case "InventoryEntry":
      exists = Boolean(
        await prisma.inventoryEntry.findUnique({ where: { id: entityId }, select: { id: true } }),
      );
      break;
    case "Delivery": {
      const row = await prisma.delivery.findUnique({
        where: { id: entityId },
        select: { departmentId: true },
      });
      exists = Boolean(row);
      departments = row ? [row.departmentId] : [];
      break;
    }
    case "Transfer": {
      const row = await prisma.transfer.findUnique({
        where: { id: entityId },
        select: { originDepartmentId: true, destinationDepartmentId: true },
      });
      exists = Boolean(row);
      departments = row ? [row.originDepartmentId, row.destinationDepartmentId] : [];
      break;
    }
    case "ReturnRecord": {
      const row = await prisma.returnRecord.findUnique({
        where: { id: entityId },
        select: { departmentId: true },
      });
      exists = Boolean(row);
      departments = row ? [row.departmentId] : [];
      break;
    }
    case "Loan": {
      const row = await prisma.loan.findUnique({ where: { id: entityId }, select: { departmentId: true } });
      exists = Boolean(row);
      departments = row ? [row.departmentId] : [];
      break;
    }
    case "MaintenanceRecord": {
      const row = await prisma.maintenanceRecord.findUnique({
        where: { id: entityId },
        select: { departmentId: true },
      });
      exists = Boolean(row);
      departments = row ? [row.departmentId] : [];
      break;
    }
    case "Disposal": {
      const row = await prisma.disposal.findUnique({
        where: { id: entityId },
        select: { departmentId: true },
      });
      exists = Boolean(row);
      departments = row ? [row.departmentId] : [];
      break;
    }
    case "PhysicalInventory": {
      const row = await prisma.physicalInventory.findUnique({
        where: { id: entityId },
        select: { departmentId: true },
      });
      exists = Boolean(row);
      departments = row ? [row.departmentId] : [];
      break;
    }
  }
  if (!exists) throw new AppError(404, "NOT_FOUND", "El expediente relacionado no existe");
  if (isDepartmentHead(req)) {
    if (!req.auth!.departmentId || !departments?.includes(req.auth!.departmentId))
      throw new AppError(403, "DEPARTMENT_SCOPE", "El expediente pertenece a otra dependencia");
  }
};

attachmentRouter.get(
  "/",
  requirePermission("attachments.view"),
  asyncHandler(async (req, res) => {
    const parsedType = metaSchema.shape.entityType.safeParse(req.query.entityType);
    const entityId = String(req.query.entityId ?? "");
    if (!parsedType.success || !z.string().uuid().safeParse(entityId).success)
      throw new AppError(422, "VALIDATION_ERROR", "Indique entityType y entityId válidos");
    await assertEntityAccess(req, parsedType.data, entityId);
    return ok(
      res,
      await prisma.attachment.findMany({
        where: { entityType: parsedType.data, entityId, deletedAt: null },
        include: { uploadedBy: { select: { id: true, firstName: true, lastName: true } } },
        orderBy: { uploadedAt: "desc" },
        take: 500,
      }),
    );
  }),
);

attachmentRouter.post(
  "/",
  requirePermission("attachments.upload"),
  upload.single("file"),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new AppError(422, "FILE_REQUIRED", "Debe seleccionar un archivo");
    try {
      const parsed = metaSchema.safeParse(req.body);
      if (!parsed.success)
        throw new AppError(422, "VALIDATION_ERROR", "Los datos del documento no son válidos", {
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        });
      const contents = await readFile(req.file.path);
      assertFileSignature(contents, req.file.mimetype);
      await assertEntityAccess(req, parsed.data.entityType, parsed.data.entityId);
      const saved = await prisma.$transaction(async (tx) => {
        let version = 1;
        if (parsed.data.replaceId) {
          const previous = await tx.attachment.findFirst({
            where: {
              id: parsed.data.replaceId,
              entityType: parsed.data.entityType,
              entityId: parsed.data.entityId,
              deletedAt: null,
            },
          });
          if (!previous) throw new AppError(404, "NOT_FOUND", "Documento a reemplazar no encontrado");
          version = previous.version + 1;
          await tx.attachment.update({ where: { id: previous.id }, data: { deletedAt: new Date() } });
        }
        const row = await tx.attachment.create({
          data: {
            kind: parsed.data.kind,
            entityType: parsed.data.entityType,
            entityId: parsed.data.entityId,
            storageKey: req.file!.filename,
            originalName: safeOriginalName(req.file!.originalname),
            mimeType: req.file!.mimetype,
            sizeBytes: req.file!.size,
            checksum: sha256(contents),
            version,
            uploadedById: req.auth!.userId,
          },
        });
        await writeAudit(tx, {
          userId: req.auth!.userId,
          action: parsed.data.replaceId ? "REPLACE_DOCUMENT" : "UPLOAD_DOCUMENT",
          module: "ATTACHMENTS",
          entity: "Attachment",
          recordId: row.id,
          newValues: row,
          ipAddress: req.ip,
        });
        return row;
      });
      return created(res, saved);
    } catch (error) {
      await unlink(req.file.path).catch(() => undefined);
      throw error;
    }
  }),
);

attachmentRouter.get(
  "/:id/download",
  requirePermission("attachments.download"),
  asyncHandler(async (req, res) => {
    const file = await prisma.attachment.findFirst({ where: { id: req.params.id, deletedAt: null } });
    if (!file) throw new AppError(404, "NOT_FOUND", "Documento no encontrado");
    const parsedType = metaSchema.shape.entityType.safeParse(file.entityType);
    if (!parsedType.success)
      throw new AppError(422, "INVALID_ATTACHMENT_ENTITY", "El tipo de expediente no es válido");
    await assertEntityAccess(req, parsedType.data, file.entityId);
    const target = path.resolve(uploadRoot, file.storageKey);
    if (!target.startsWith(`${uploadRoot}${path.sep}`))
      throw new AppError(400, "INVALID_STORAGE_KEY", "Ruta de archivo inválida");
    await stat(target).catch(() => {
      throw new AppError(404, "FILE_MISSING", "El archivo físico no está disponible");
    });
    await prisma.auditLog.create({
      data: {
        userId: req.auth!.userId,
        action: "DOWNLOAD_DOCUMENT",
        module: "ATTACHMENTS",
        entity: "Attachment",
        recordId: file.id,
        result: "SUCCESS",
        ipAddress: req.ip,
        userAgent: req.header("user-agent"),
      },
    });
    res.download(target, file.originalName);
  }),
);

attachmentRouter.delete(
  "/:id",
  requirePermission("attachments.delete"),
  asyncHandler(async (req, res) => {
    const previous = await prisma.attachment.findFirst({ where: { id: req.params.id, deletedAt: null } });
    if (!previous) throw new AppError(404, "NOT_FOUND", "Documento no encontrado");
    const parsedType = metaSchema.shape.entityType.safeParse(previous.entityType);
    if (!parsedType.success)
      throw new AppError(422, "INVALID_ATTACHMENT_ENTITY", "El tipo de expediente no es válido");
    await assertEntityAccess(req, parsedType.data, previous.entityId);
    await prisma.$transaction(async (tx) => {
      await tx.attachment.update({ where: { id: previous.id }, data: { deletedAt: new Date() } });
      await writeAudit(tx, {
        userId: req.auth!.userId,
        action: "DELETE_DOCUMENT",
        module: "ATTACHMENTS",
        entity: "Attachment",
        recordId: previous.id,
        previousValues: previous,
        newValues: { deletedAt: new Date() },
        ipAddress: req.ip,
      });
    });
    return ok(res, { message: "Documento retirado de la vista; se conserva la trazabilidad" });
  }),
);
