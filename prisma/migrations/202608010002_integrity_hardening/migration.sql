-- Defense-in-depth constraints for quantities, monetary totals and polymorphic details.
ALTER TABLE "users" ADD CONSTRAINT "users_failed_attempts_nonnegative" CHECK ("failedAttempts" >= 0);

ALTER TABLE "purchase_details" ADD CONSTRAINT "purchase_details_positive_values" CHECK (
  "quantity" > 0 AND "unitPrice" > 0 AND "taxRate" >= 0 AND "taxRate" <= 1 AND
  "subtotal" >= 0 AND "enteredQuantity" >= 0 AND "enteredQuantity" <= "quantity"
);

ALTER TABLE "purchases" ADD CONSTRAINT "purchases_total_consistent" CHECK (
  "subtotal" >= 0 AND "taxTotal" >= 0 AND "total" = "subtotal" + "taxTotal"
);

ALTER TABLE "purchases" ADD CONSTRAINT "purchases_cancellation_trace" CHECK (
  "status" <> 'CANCELLED' OR
  ("cancelledAt" IS NOT NULL AND "cancelledById" IS NOT NULL AND "cancellationReason" IS NOT NULL)
);

ALTER TABLE "inventory_entry_details" ADD CONSTRAINT "entry_details_nonnegative" CHECK (
  "acceptedQuantity" >= 0 AND "damagedQuantity" >= 0 AND "rejectedQuantity" >= 0 AND
  "missingQuantity" >= 0 AND
  "acceptedQuantity" + "damagedQuantity" + "rejectedQuantity" + "missingQuantity" > 0
);

ALTER TABLE "inventory_entries" ADD CONSTRAINT "inventory_entries_cancellation_trace" CHECK (
  "status" <> 'CANCELLED' OR
  ("cancelledAt" IS NOT NULL AND "cancelledById" IS NOT NULL AND "cancellationReason" IS NOT NULL)
);

ALTER TABLE "inventory_entries" ADD CONSTRAINT "inventory_entries_confirmation_trace" CHECK (
  "status" <> 'CONFIRMED' OR "confirmedAt" IS NOT NULL
);

ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_positive_quantity" CHECK (
  "quantity" > 0
);

ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_cancellation_trace" CHECK (
  "status" <> 'CANCELLED' OR
  ("cancelledAt" IS NOT NULL AND "cancelledById" IS NOT NULL AND "cancellationReason" IS NOT NULL)
);

ALTER TABLE "assets" ADD CONSTRAINT "assets_valid_value_version" CHECK (
  "acquisitionValue" > 0 AND "version" >= 0
);

CREATE UNIQUE INDEX "assets_serial_number_case_insensitive_key"
ON "assets" (lower("serialNumber"))
WHERE "serialNumber" IS NOT NULL AND "deletedAt" IS NULL;

ALTER TABLE "supplies" ADD CONSTRAINT "supplies_nonnegative_stock" CHECK (
  "stock" >= 0 AND "minimumStock" >= 0 AND "version" >= 0
);

ALTER TABLE "delivery_items" ADD CONSTRAINT "delivery_items_single_product" CHECK (
  num_nonnulls("assetId", "supplyId") = 1
);

ALTER TABLE "delivery_items" ADD CONSTRAINT "delivery_items_valid_quantities" CHECK (
  "quantity" > 0 AND "returnedQuantity" >= 0 AND "returnedQuantity" <= "quantity"
);

ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_cancellation_trace" CHECK (
  "status" <> 'CANCELLED' OR
  ("cancelledAt" IS NOT NULL AND "cancelledById" IS NOT NULL AND "cancellationReason" IS NOT NULL)
);

ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_confirmation_trace" CHECK (
  "status" NOT IN ('DELIVERED', 'RECEIVED', 'PARTIALLY_RETURNED', 'RETURNED') OR
  ("confirmedAt" IS NOT NULL AND "confirmedById" IS NOT NULL)
);

ALTER TABLE "returns" ADD CONSTRAINT "returns_single_product" CHECK (
  num_nonnulls("assetId", "supplyId") = 1 AND "quantity" > 0
);

ALTER TABLE "inventory_movements" ADD CONSTRAINT "movements_single_product" CHECK (
  num_nonnulls("assetId", "supplyId") = 1
);

ALTER TABLE "inventory_movements" ADD CONSTRAINT "movements_valid_quantity" CHECK (
  "quantity" <> 0 OR "type" = 'RESERVATION'
);

ALTER TABLE "loans" ADD CONSTRAINT "loans_valid_dates" CHECK (
  "dueAt" > "deliveredAt" AND ("returnedAt" IS NULL OR "returnedAt" >= "deliveredAt")
);

ALTER TABLE "loans" ADD CONSTRAINT "loans_cancellation_trace" CHECK (
  "status" <> 'CANCELLED' OR
  ("cancelledAt" IS NOT NULL AND "cancelledById" IS NOT NULL AND "cancellationReason" IS NOT NULL)
);

ALTER TABLE "loans" ADD CONSTRAINT "loans_return_trace" CHECK (
  "status" <> 'RETURNED' OR
  ("returnedAt" IS NOT NULL AND "returnedById" IS NOT NULL AND "conditionIn" IS NOT NULL)
);

ALTER TABLE "transfers" ADD CONSTRAINT "transfers_decision_trace" CHECK (
  ("status" NOT IN ('AUTHORIZED', 'COMPLETED') OR
    ("authorizedAt" IS NOT NULL AND "authorizedById" IS NOT NULL)) AND
  ("status" <> 'COMPLETED' OR
    ("completedAt" IS NOT NULL AND "performedById" IS NOT NULL)) AND
  ("status" NOT IN ('REJECTED', 'CANCELLED') OR "decisionReason" IS NOT NULL) AND
  ("status" <> 'CANCELLED' OR
    ("cancelledAt" IS NOT NULL AND "cancelledById" IS NOT NULL))
);

ALTER TABLE "maintenance_records" ADD CONSTRAINT "maintenance_nonnegative_cost" CHECK (
  "estimatedCost" >= 0 AND ("finalCost" IS NULL OR "finalCost" >= 0)
);

ALTER TABLE "maintenance_records" ADD CONSTRAINT "maintenance_valid_dates" CHECK (
  ("estimatedReturn" IS NULL OR "estimatedReturn" >= "sentAt") AND
  ("returnedAt" IS NULL OR "returnedAt" >= "sentAt")
);

ALTER TABLE "maintenance_records" ADD CONSTRAINT "maintenance_cancellation_trace" CHECK (
  "status" <> 'CANCELLED' OR
  ("cancelledAt" IS NOT NULL AND "cancelledById" IS NOT NULL AND "cancellationReason" IS NOT NULL)
);

ALTER TABLE "maintenance_records" ADD CONSTRAINT "maintenance_workflow_trace" CHECK (
  ("status" NOT IN ('AUTHORIZED', 'IN_PROGRESS', 'COMPLETED') OR "authorizedById" IS NOT NULL) AND
  ("status" <> 'COMPLETED' OR
    ("returnedAt" IS NOT NULL AND "diagnosis" IS NOT NULL AND "repair" IS NOT NULL AND
     "result" IS NOT NULL AND "finalCost" IS NOT NULL))
);

ALTER TABLE "physical_inventories" ADD CONSTRAINT "physical_inventory_scope_required" CHECK (
  num_nonnulls("warehouseId", "departmentId", "locationId") >= 1
);

ALTER TABLE "physical_inventories" ADD CONSTRAINT "physical_inventory_cancellation_trace" CHECK (
  "status" <> 'CANCELLED' OR
  ("cancelledAt" IS NOT NULL AND "cancelledById" IS NOT NULL AND "cancellationReason" IS NOT NULL)
);

ALTER TABLE "physical_inventories" ADD CONSTRAINT "physical_inventory_close_trace" CHECK (
  "status" <> 'CLOSED' OR ("closedAt" IS NOT NULL AND "authorizedById" IS NOT NULL)
);

ALTER TABLE "disposals" ADD CONSTRAINT "disposals_workflow_trace" CHECK (
  ("status" NOT IN ('AUTHORIZED', 'REJECTED', 'COMPLETED') OR
    ("decidedAt" IS NOT NULL AND "authorizedById" IS NOT NULL AND "resolution" IS NOT NULL)) AND
  ("status" <> 'COMPLETED' OR
    ("finalizedAt" IS NOT NULL AND "finalizedById" IS NOT NULL))
);

ALTER TABLE "physical_inventory_items" ADD CONSTRAINT "physical_items_valid_identity" CHECK (
  num_nonnulls("assetId", "supplyId") <= 1 AND
  num_nonnulls("assetId", "supplyId", "unexpectedCode") >= 1 AND
  "expectedQuantity" >= 0 AND "countedQuantity" >= 0
);

CREATE UNIQUE INDEX "physical_items_inventory_asset_key"
ON "physical_inventory_items" ("physicalInventoryId", "assetId")
WHERE "assetId" IS NOT NULL;

CREATE UNIQUE INDEX "physical_items_inventory_supply_key"
ON "physical_inventory_items" ("physicalInventoryId", "supplyId")
WHERE "supplyId" IS NOT NULL;

CREATE UNIQUE INDEX "physical_items_inventory_unexpected_code_key"
ON "physical_inventory_items" ("physicalInventoryId", lower("unexpectedCode"))
WHERE "unexpectedCode" IS NOT NULL;

ALTER TABLE "attachments" ADD CONSTRAINT "attachments_valid_size_version" CHECK (
  "sizeBytes" > 0 AND "version" > 0
);

-- The application role can append to the two ledgers but cannot rewrite history.
CREATE OR REPLACE FUNCTION prevent_immutable_ledger_mutation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'SIMABI immutable ledger rows cannot be updated or deleted';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_logs_immutable
BEFORE UPDATE OR DELETE ON "audit_logs"
FOR EACH ROW EXECUTE FUNCTION prevent_immutable_ledger_mutation();

CREATE TRIGGER inventory_movements_immutable
BEFORE UPDATE OR DELETE ON "inventory_movements"
FOR EACH ROW EXECUTE FUNCTION prevent_immutable_ledger_mutation();
