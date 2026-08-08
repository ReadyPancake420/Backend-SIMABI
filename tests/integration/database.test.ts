import { PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const safeTestDatabase = Boolean(url && /(_test|test_)/i.test(url));
const db = safeTestDatabase ? new PrismaClient({ datasources: { db: { url } } }) : null;

describe.skipIf(!safeTestDatabase)("integración PostgreSQL aislada", () => {
  afterAll(async () => db?.$disconnect());

  it("tiene la migración aplicada y puede consultar catálogos", async () => {
    const result = await db!.$queryRaw<Array<{ count: bigint }>>`SELECT COUNT(*)::bigint AS count FROM roles`;
    expect(Number(result[0]?.count)).toBeGreaterThanOrEqual(0);
  });

  it("tiene claves, restricciones y disparadores de trazabilidad", async () => {
    const constraints = await db!.$queryRaw<Array<{ name: string }>>`
      SELECT conname AS name
      FROM pg_constraint
      WHERE conname IN (
        'purchase_details_positive_values',
        'delivery_items_single_product',
        'loans_cancellation_trace',
        'supplier_returns_positive_quantity',
        'physical_inventory_scope_required'
      )
    `;
    const indexes = await db!.$queryRaw<Array<{ name: string }>>`
      SELECT indexname AS name
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname IN (
          'assets_serial_number_case_insensitive_key',
          'physical_items_inventory_asset_key',
          'physical_items_inventory_supply_key',
          'physical_items_inventory_unexpected_code_key'
        )
    `;
    const triggers = await db!.$queryRaw<Array<{ name: string }>>`
      SELECT tgname AS name
      FROM pg_trigger
      WHERE NOT tgisinternal
        AND tgname IN ('audit_logs_immutable', 'inventory_movements_immutable')
    `;
    expect(constraints.map((row) => row.name).sort()).toEqual([
      "delivery_items_single_product",
      "loans_cancellation_trace",
      "physical_inventory_scope_required",
      "purchase_details_positive_values",
      "supplier_returns_positive_quantity",
    ]);
    expect(indexes.map((row) => row.name).sort()).toEqual([
      "assets_serial_number_case_insensitive_key",
      "physical_items_inventory_asset_key",
      "physical_items_inventory_supply_key",
      "physical_items_inventory_unexpected_code_key",
    ]);
    expect(triggers.map((row) => row.name).sort()).toEqual([
      "audit_logs_immutable",
      "inventory_movements_immutable",
    ]);
  });
});
