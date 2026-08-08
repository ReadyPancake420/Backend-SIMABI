import type { Prisma, PrismaClient } from "@prisma/client";

type DbClient = Prisma.TransactionClient | PrismaClient;

export const nextCode = async (db: DbClient, prefix: string, date = new Date()) => {
  const year = Number(
    new Intl.DateTimeFormat("en", { year: "numeric", timeZone: "America/Guatemala" }).format(date),
  );
  const sequence = await db.sequence.upsert({
    where: { prefix_year: { prefix, year } },
    create: { prefix, year, current: 1 },
    update: { current: { increment: 1 } },
  });
  return `${prefix}-${year}-${String(sequence.current).padStart(6, "0")}`;
};
