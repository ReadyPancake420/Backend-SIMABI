import type { Prisma } from "@prisma/client";
import { currentRequestContext } from "./request-context.js";

export interface AuditInput {
  userId?: string;
  action: string;
  module: string;
  entity: string;
  recordId?: string;
  previousValues?: unknown;
  newValues?: unknown;
  result?: string;
  reason?: string;
  ipAddress?: string;
  userAgent?: string;
}

const json = (value: unknown): Prisma.InputJsonValue | undefined =>
  value === undefined ? undefined : (JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue);

export const writeAudit = (db: Prisma.TransactionClient, input: AuditInput) => {
  const context = currentRequestContext();
  return db.auditLog.create({
    data: {
      userId: input.userId,
      action: input.action,
      module: input.module,
      entity: input.entity,
      recordId: input.recordId,
      previousValues: json(input.previousValues),
      newValues: json(input.newValues),
      result: input.result ?? "SUCCESS",
      reason: input.reason,
      ipAddress: input.ipAddress ?? context?.ipAddress,
      userAgent: input.userAgent ?? context?.userAgent,
    },
  });
};
