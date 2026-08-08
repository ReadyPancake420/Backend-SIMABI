import { AppError } from "./app-error.js";
import type { AssetStatus, PurchaseStatus } from "@prisma/client";

export const stateMachine = <T extends string>(transitions: Record<T, readonly T[]>) => ({
  canMove(from: T, to: T) {
    return transitions[from]?.includes(to) ?? false;
  },
  assert(from: T, to: T, entity = "registro") {
    if (!(transitions[from]?.includes(to) ?? false)) {
      throw new AppError(
        409,
        "INVALID_STATE_TRANSITION",
        `No se permite cambiar ${entity} de ${from} a ${to}`,
      );
    }
  },
});

export const purchaseMachine = stateMachine<PurchaseStatus>({
  DRAFT: ["REGISTERED", "CANCELLED"],
  REGISTERED: ["CONFIRMED", "CANCELLED"],
  CONFIRMED: ["PARTIALLY_ENTERED", "ENTERED", "CANCELLED"],
  PARTIALLY_ENTERED: ["ENTERED", "CANCELLED"],
  ENTERED: [],
  CANCELLED: [],
} as const);

export const assetMachine = stateMachine<AssetStatus>({
  AVAILABLE: [
    "RESERVED",
    "ASSIGNED",
    "LOANED",
    "IN_TRANSFER",
    "IN_MAINTENANCE",
    "DAMAGED",
    "DISPOSAL_PENDING",
  ],
  RESERVED: ["AVAILABLE", "ASSIGNED"],
  ASSIGNED: ["AVAILABLE", "IN_TRANSFER", "IN_REVIEW", "IN_MAINTENANCE", "DAMAGED", "DISPOSAL_PENDING"],
  LOANED: ["AVAILABLE", "DAMAGED", "LOST"],
  IN_TRANSFER: ["AVAILABLE", "ASSIGNED"],
  IN_REVIEW: ["AVAILABLE", "IN_MAINTENANCE", "DISPOSAL_PENDING"],
  IN_MAINTENANCE: ["AVAILABLE", "ASSIGNED", "DAMAGED", "DISPOSAL_PENDING"],
  DAMAGED: ["IN_MAINTENANCE", "DISPOSAL_PENDING"],
  LOST: ["AVAILABLE", "DISPOSAL_PENDING"],
  STOLEN: ["DISPOSAL_PENDING"],
  DISPOSAL_PENDING: ["AVAILABLE", "DISPOSED"],
  DISPOSED: [],
} as const);
