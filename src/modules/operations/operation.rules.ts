import type { Prisma } from "@prisma/client";
import type { AssetStatus, ReturnDestination } from "@prisma/client";

export const allDeliveryItemsReturned = (
  items: Array<{ quantity: Prisma.Decimal; returnedQuantity: Prisma.Decimal }>,
) => items.every((item) => item.returnedQuantity.greaterThanOrEqualTo(item.quantity));

export const effectiveLoanStatus = (
  status: "ACTIVE" | "OVERDUE" | "RETURNED" | "CANCELLED",
  dueAt: Date,
  now = new Date(),
) => (status === "ACTIVE" && dueAt < now ? "OVERDUE" : status);

export const returnDestinationAssetStatus = (destination: ReturnDestination): AssetStatus =>
  destination === "AVAILABLE" ? "AVAILABLE" : "IN_REVIEW";
