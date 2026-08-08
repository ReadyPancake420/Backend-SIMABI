import { NotificationType } from "@prisma/client";
import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import { writeAudit } from "./audit.service.js";

interface Notice {
  type: NotificationType;
  title: string;
  message: string;
  entityType: string;
  entityId: string;
  route: string;
  permission: string;
  departmentIds?: Array<string | null>;
}

const notifyMany = async (assignments: Array<{ userId: string; notices: Notice[] }>) => {
  if (!assignments.length) return;
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: env.TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const rows = assignments.flatMap(({ userId, notices }) =>
    notices.map(({ permission: _permission, departmentIds: _departmentIds, ...notice }) => ({
      userId,
      ...notice,
      dedupeKey: `${day}:${userId}:${notice.type}:${notice.entityType}:${notice.entityId}`,
    })),
  );
  for (let index = 0; index < rows.length; index += 5000)
    await prisma.notification.createMany({ data: rows.slice(index, index + 5000), skipDuplicates: true });
};

export const refreshOperationalNotifications = async () => {
  await prisma.$transaction(async (tx) => {
    const overdue = await tx.loan.findMany({
      where: { status: "ACTIVE", dueAt: { lt: new Date() } },
      select: { id: true },
      take: 2000,
    });
    if (!overdue.length) return;
    const ids = overdue.map(({ id }) => id);
    const updated = await tx.loan.updateMany({
      where: { id: { in: ids }, status: "ACTIVE" },
      data: { status: "OVERDUE" },
    });
    if (updated.count)
      await writeAudit(tx, {
        action: "MARK_OVERDUE",
        module: "LOANS",
        entity: "Loan",
        recordId: "scheduled-batch",
        previousValues: { status: "ACTIVE" },
        newValues: { status: "OVERDUE", count: updated.count, candidateIds: ids },
        reason: "Fecha prevista de devolución vencida",
      });
  });
  const recipients = await prisma.user.findMany({
    where: { status: "ACTIVE", deletedAt: null, userRoles: { some: { role: { active: true } } } },
    select: {
      id: true,
      departmentId: true,
      userRoles: {
        where: { role: { active: true } },
        select: {
          role: {
            select: {
              code: true,
              permissions: { select: { permission: { select: { code: true } } } },
            },
          },
        },
      },
    },
  });
  if (!recipients.length) return;
  const [purchases, supplies, transfers, maintenances, disposals, deliveries, loans] = await Promise.all([
    prisma.purchase.findMany({
      where: { status: { in: ["CONFIRMED", "PARTIALLY_ENTERED"] } },
      select: { id: true, code: true },
      take: 2000,
    }),
    prisma.supply.findMany({
      where: { active: true, deletedAt: null },
      select: { id: true, code: true, name: true, stock: true, minimumStock: true, departmentId: true },
      take: 2000,
    }),
    prisma.transfer.findMany({
      where: { status: "REQUESTED" },
      select: { id: true, code: true, originDepartmentId: true, destinationDepartmentId: true },
      take: 2000,
    }),
    prisma.maintenanceRecord.findMany({
      where: { status: { in: ["REQUESTED", "IN_PROGRESS"] } },
      select: { id: true, code: true, departmentId: true },
      take: 2000,
    }),
    prisma.disposal.findMany({
      where: { status: { in: ["REQUESTED", "UNDER_REVIEW"] } },
      select: { id: true, code: true, departmentId: true },
      take: 2000,
    }),
    prisma.delivery.findMany({
      where: { status: "PENDING" },
      select: { id: true, code: true, departmentId: true },
      take: 2000,
    }),
    prisma.loan.findMany({
      where: { status: "OVERDUE" },
      select: { id: true, code: true, departmentId: true },
      take: 2000,
    }),
  ]);
  const purchaseDocuments = await prisma.attachment.findMany({
    where: {
      entityType: "Purchase",
      entityId: { in: purchases.map(({ id }) => id) },
      kind: { in: ["NPG", "INVOICE"] },
      deletedAt: null,
    },
    select: { entityId: true, kind: true },
    take: 4000,
  });
  const purchaseDocumentKinds = new Map<string, Set<string>>();
  for (const document of purchaseDocuments) {
    const kinds = purchaseDocumentKinds.get(document.entityId) ?? new Set<string>();
    kinds.add(document.kind);
    purchaseDocumentKinds.set(document.entityId, kinds);
  }
  const notices: Notice[] = [
    ...purchases.map((row) => ({
      type: NotificationType.PURCHASE_PENDING,
      title: "Adquisición pendiente de ingreso",
      message: `${row.code} aún tiene productos por ingresar`,
      entityType: "Purchase",
      entityId: row.id,
      route: `/adquisiciones/${row.id}`,
      permission: "purchases.view",
    })),
    ...purchases
      .filter((row) => {
        const kinds = purchaseDocumentKinds.get(row.id);
        return !kinds?.has("NPG") || !kinds.has("INVOICE");
      })
      .map((row) => ({
        type: NotificationType.MISSING_DOCUMENT,
        title: "Documento de adquisición pendiente",
        message: `${row.code} no posee factura y NPG completos en su expediente`,
        entityType: "Purchase",
        entityId: row.id,
        route: `/adquisiciones/${row.id}`,
        permission: "purchases.view",
      })),
    ...supplies
      .filter((row) => row.stock.lessThanOrEqualTo(row.minimumStock))
      .map((row) => ({
        type: NotificationType.LOW_STOCK,
        title: "Existencia baja",
        message: `${row.code} · ${row.name} alcanzó su nivel mínimo`,
        entityType: "Supply",
        entityId: row.id,
        route: `/inventario/suministros/${row.id}`,
        permission: "inventory.view",
        departmentIds: [row.departmentId],
      })),
    ...transfers.map((row) => ({
      type: NotificationType.TRANSFER_PENDING,
      title: "Traslado pendiente",
      message: `${row.code} requiere autorización`,
      entityType: "Transfer",
      entityId: row.id,
      route: `/traslados/${row.id}`,
      permission: "transfers.view",
      departmentIds: [row.originDepartmentId, row.destinationDepartmentId],
    })),
    ...maintenances.map((row) => ({
      type: NotificationType.MAINTENANCE_PENDING,
      title: "Mantenimiento pendiente",
      message: `${row.code} requiere seguimiento`,
      entityType: "MaintenanceRecord",
      entityId: row.id,
      route: `/mantenimientos/${row.id}`,
      permission: "maintenance.view",
      departmentIds: [row.departmentId],
    })),
    ...disposals.map((row) => ({
      type: NotificationType.DISPOSAL_REQUEST,
      title: "Solicitud de baja",
      message: `${row.code} requiere decisión`,
      entityType: "Disposal",
      entityId: row.id,
      route: `/bajas/${row.id}`,
      permission: "disposals.view",
      departmentIds: [row.departmentId],
    })),
    ...deliveries.map((row) => ({
      type: NotificationType.DELIVERY_PENDING,
      title: "Entrega pendiente",
      message: `${row.code} requiere confirmación`,
      entityType: "Delivery",
      entityId: row.id,
      route: `/entregas/${row.id}`,
      permission: "deliveries.view",
      departmentIds: [row.departmentId],
    })),
    ...loans.map((row) => ({
      type: NotificationType.LOAN_OVERDUE,
      title: "Préstamo vencido",
      message: `${row.code} superó la fecha prevista de devolución`,
      entityType: "Loan",
      entityId: row.id,
      route: `/prestamos/${row.id}`,
      permission: "loans.view",
      departmentIds: [row.departmentId],
    })),
  ];
  await notifyMany(
    recipients.map((recipient) => {
      const roleCodes = recipient.userRoles.map(({ role }) => role.code);
      const permissions = new Set(
        recipient.userRoles.flatMap(({ role }) => role.permissions.map(({ permission }) => permission.code)),
      );
      const departmentScoped =
        roleCodes.includes("DEPARTMENT_HEAD") &&
        !roleCodes.some((role) => ["SUPERADMIN", "ADMIN_MUNICIPAL"].includes(role));
      return {
        userId: recipient.id,
        notices: notices.filter(
          (notice) =>
            (permissions.has("*") || permissions.has(notice.permission)) &&
            (!departmentScoped ||
              Boolean(recipient.departmentId && notice.departmentIds?.includes(recipient.departmentId))),
        ),
      };
    }),
  );
};

export const startNotificationScheduler = () => {
  void refreshOperationalNotifications().catch((error) =>
    console.error("No fue posible actualizar notificaciones", error),
  );
  const timer = setInterval(
    () =>
      void refreshOperationalNotifications().catch((error) =>
        console.error("No fue posible actualizar notificaciones", error),
      ),
    5 * 60_000,
  );
  timer.unref();
};
