import bcrypt from "bcrypt";
import { PrismaClient } from "@prisma/client";
import "dotenv/config";

const prisma = new PrismaClient();

const modules: Record<string, string[]> = {
  dashboard: ["view"],
  users: ["view", "create", "edit", "deactivate", "reset-password"],
  roles: ["manage"],
  catalogs: ["view", "manage"],
  departments: ["view", "create", "edit", "deactivate"],
  employees: ["view", "personal.view", "create", "edit", "deactivate"],
  suppliers: ["view", "create", "edit", "deactivate"],
  categories: ["view", "create", "edit", "deactivate"],
  brands: ["view", "create", "edit", "deactivate"],
  units: ["view", "create", "edit", "deactivate"],
  warehouses: ["view", "create", "edit", "deactivate"],
  locations: ["view", "create", "edit", "deactivate"],
  purchases: ["view", "create", "edit", "approve", "cancel"],
  "supplier-returns": ["view", "create", "cancel"],
  entries: ["view", "create", "confirm", "cancel"],
  inventory: ["view", "edit", "reserve", "adjust"],
  movements: ["view"],
  deliveries: ["view", "create", "confirm", "cancel"],
  returns: ["view", "create"],
  transfers: ["view", "create", "approve", "execute", "cancel"],
  loans: ["view", "create", "return", "cancel"],
  maintenance: ["view", "create", "approve", "execute", "complete", "cancel"],
  disposals: ["view", "create", "approve", "complete"],
  audits: ["view", "create", "count", "approve", "cancel"],
  attachments: ["view", "upload", "download", "delete"],
  reports: ["view", "download"],
  audit: ["view"],
  settings: ["view", "edit"],
};

const allCodes = Object.entries(modules).flatMap(([module, actions]) =>
  actions.map((action) => `${module}.${action}`),
);

const roles = [
  {
    code: "SUPERADMIN",
    name: "Superadministrador técnico",
    description: "Acceso técnico integral y administración de seguridad.",
    permissions: allCodes,
  },
  {
    code: "ADMIN_MUNICIPAL",
    name: "Administrador municipal",
    description: "Administración funcional del sistema.",
    permissions: allCodes.filter((code) => code !== "settings.edit"),
  },
  {
    code: "INVENTORY_MANAGER",
    name: "Encargado de inventario",
    description: "Bienes, movimientos, entregas y ciclos de vida.",
    permissions: allCodes.filter(
      (code) =>
        code === "catalogs.view" ||
        [
          "dashboard",
          "departments",
          "employees",
          "categories",
          "brands",
          "units",
          "warehouses",
          "locations",
          "entries",
          "inventory",
          "movements",
          "deliveries",
          "returns",
          "transfers",
          "loans",
          "maintenance",
          "disposals",
          "audits",
          "attachments",
          "supplier-returns",
          "reports",
        ].includes(code.split(".")[0]!),
    ),
  },
  {
    code: "PURCHASES_MANAGER",
    name: "Encargado de adquisiciones",
    description: "Compras, proveedores y documentación de adquisición.",
    permissions: allCodes.filter(
      (code) =>
        code === "catalogs.view" ||
        [
          "dashboard",
          "suppliers",
          "categories",
          "brands",
          "units",
          "purchases",
          "supplier-returns",
          "entries",
          "attachments",
          "reports",
        ].includes(code.split(".")[0]!),
    ),
  },
  {
    code: "WAREHOUSE_MANAGER",
    name: "Encargado de bodega",
    description: "Recepciones, existencias, entregas y devoluciones.",
    permissions: allCodes.filter(
      (code) =>
        code === "catalogs.view" ||
        [
          "dashboard",
          "warehouses",
          "locations",
          "entries",
          "supplier-returns",
          "inventory",
          "movements",
          "deliveries",
          "returns",
          "transfers",
          "loans",
          "attachments",
          "reports",
        ].includes(code.split(".")[0]!),
    ),
  },
  {
    code: "DEPARTMENT_HEAD",
    name: "Jefe de dependencia",
    description: "Consulta y aprobación operativa de su dependencia.",
    permissions: [
      "dashboard.view",
      "employees.view",
      "inventory.view",
      "movements.view",
      "deliveries.view",
      "deliveries.confirm",
      "returns.view",
      "returns.create",
      "transfers.view",
      "transfers.create",
      "loans.view",
      "attachments.view",
      "attachments.download",
      "reports.view",
    ],
  },
  {
    code: "AUDITOR",
    name: "Auditor",
    description: "Consulta completa, inventarios físicos, reportes y bitácora sin modificación operativa.",
    permissions: [
      "dashboard.view",
      "catalogs.view",
      "purchases.view",
      "entries.view",
      "inventory.view",
      "movements.view",
      "deliveries.view",
      "returns.view",
      "transfers.view",
      "loans.view",
      "maintenance.view",
      "disposals.view",
      "audits.view",
      "audits.create",
      "audits.count",
      "attachments.view",
      "attachments.download",
      "reports.view",
      "reports.download",
      "audit.view",
      "settings.view",
    ],
  },
  {
    code: "READ_ONLY",
    name: "Usuario de consulta",
    description: "Consulta básica sin operaciones de escritura.",
    permissions: ["dashboard.view", "catalogs.view", "inventory.view", "movements.view", "reports.view"],
  },
] as const;

async function main() {
  const permissionIds = new Map<string, string>();
  for (const [module, actions] of Object.entries(modules)) {
    for (const action of actions) {
      const code = `${module}.${action}`;
      const row = await prisma.permission.upsert({
        where: { code },
        create: { code, module, description: `${action} en ${module}` },
        update: { module },
      });
      permissionIds.set(code, row.id);
    }
  }
  for (const definition of roles) {
    const role = await prisma.role.upsert({
      where: { code: definition.code },
      create: {
        code: definition.code,
        name: definition.name,
        description: definition.description,
        isSystem: true,
      },
      update: { name: definition.name, description: definition.description, active: true },
    });
    await prisma.rolePermission.deleteMany({ where: { roleId: role.id } });
    await prisma.rolePermission.createMany({
      data: definition.permissions.map((code) => ({
        roleId: role.id,
        permissionId: permissionIds.get(code)!,
      })),
      skipDuplicates: true,
    });
  }

  const department = await prisma.department.upsert({
    where: { code: "ADM" },
    create: {
      code: "ADM",
      name: "Administración Municipal",
      description: "Dependencia inicial configurable",
    },
    update: {},
  });
  const warehouse = await prisma.warehouse.upsert({
    where: { code: "BOD-CENTRAL" },
    create: { code: "BOD-CENTRAL", name: "Bodega Central", description: "Bodega municipal principal" },
    update: {},
  });
  await prisma.location.upsert({
    where: { code: "BOD-CENTRAL-A1" },
    create: { code: "BOD-CENTRAL-A1", name: "Área general A1", warehouseId: warehouse.id },
    update: { warehouseId: warehouse.id },
  });
  await prisma.category.upsert({
    where: { code: "MOB" },
    create: { code: "MOB", name: "Mobiliario y equipo" },
    update: {},
  });
  await prisma.category.upsert({
    where: { code: "TEC" },
    create: { code: "TEC", name: "Equipo tecnológico" },
    update: {},
  });
  await prisma.category.upsert({
    where: { code: "SUM" },
    create: { code: "SUM", name: "Suministros y consumibles" },
    update: {},
  });
  await prisma.brand.upsert({ where: { name: "Genérica" }, create: { name: "Genérica" }, update: {} });
  for (const unit of [
    { code: "UND", name: "Unidad", symbol: "u" },
    { code: "CAJ", name: "Caja", symbol: "caja" },
    { code: "RES", name: "Resma", symbol: "resma" },
    { code: "GLN", name: "Galón", symbol: "gal" },
  ]) {
    await prisma.unit.upsert({ where: { code: unit.code }, create: unit, update: unit });
  }
  for (const setting of [
    {
      key: "municipality.name",
      value: process.env.MUNICIPALITY_NAME || "Municipalidad",
      description: "Nombre institucional",
    },
    {
      key: "timezone",
      value: process.env.TIMEZONE || "America/Guatemala",
      description: "Zona horaria institucional",
    },
    {
      key: "inventory.require_serial",
      value: "false",
      description: "Permite bienes legítimamente sin número de serie",
    },
    { key: "notifications.low_stock", value: "true", description: "Alertas de existencias bajas" },
  ])
    await prisma.setting.upsert({
      where: { key: setting.key },
      create: setting,
      update: { description: setting.description },
    });

  const referenceCatalogs: Record<string, Array<[string, string]>> = {
    ASSET_STATUS: [
      ["AVAILABLE", "Disponible"],
      ["RESERVED", "Reservado"],
      ["ASSIGNED", "Asignado"],
      ["LOANED", "Prestado"],
      ["IN_TRANSFER", "En traslado"],
      ["IN_REVIEW", "En revisión"],
      ["IN_MAINTENANCE", "En mantenimiento"],
      ["DAMAGED", "Dañado"],
      ["LOST", "Extraviado"],
      ["STOLEN", "Robado"],
      ["DISPOSAL_PENDING", "En proceso de baja"],
      ["DISPOSED", "Dado de baja"],
    ],
    ASSET_TYPE: [
      ["FURNITURE", "Mobiliario"],
      ["COMPUTER", "Equipo de cómputo"],
      ["VEHICLE", "Vehículo"],
      ["MACHINERY", "Maquinaria"],
      ["OTHER", "Otro"],
    ],
    PRODUCT_TYPE: [
      ["ASSET", "Bien inventariable"],
      ["SUPPLY", "Suministro consumible"],
    ],
    MOVEMENT_TYPE: [
      ["ENTRY", "Entrada"],
      ["EXIT", "Salida"],
      ["DELIVERY", "Entrega"],
      ["RETURN", "Devolución"],
      ["TRANSFER", "Traslado"],
      ["LOAN", "Préstamo"],
      ["LOAN_RETURN", "Devolución de préstamo"],
      ["MAINTENANCE_OUT", "Salida a mantenimiento"],
      ["MAINTENANCE_RETURN", "Retorno de mantenimiento"],
      ["DISPOSAL", "Baja"],
      ["ADJUSTMENT", "Ajuste"],
      ["RESERVATION", "Reserva"],
    ],
    DOCUMENT_TYPE: [
      ["INVOICE", "Factura"],
      ["NPG", "Documento NPG"],
      ["PURCHASE_ORDER", "Orden de compra"],
      ["RECORD", "Acta o constancia"],
      ["REPORT", "Informe"],
      ["PHOTO", "Fotografía"],
    ],
    DISPOSAL_REASON: [
      ["DETERIORO", "Deterioro"],
      ["OBSOLESCENCIA", "Obsolescencia"],
      ["PERDIDA", "Pérdida"],
      ["ROBO", "Robo"],
      ["DESTRUCCION", "Destrucción"],
      ["DONACION", "Donación"],
      ["VENTA_AUTORIZADA", "Venta autorizada"],
      ["IRREPARABLE", "Bien irreparable"],
      ["ERROR_REGISTRO", "Error de registro"],
    ],
    MAINTENANCE_TYPE: [
      ["PREVENTIVE", "Preventivo"],
      ["CORRECTIVE", "Correctivo"],
      ["CALIBRATION", "Calibración"],
      ["INSPECTION", "Inspección"],
    ],
    FUNDING_SOURCE: [
      ["MUNICIPAL", "Fondos municipales"],
      ["CENTRAL_GOVERNMENT", "Gobierno central"],
      ["DONATION", "Donación"],
      ["OTHER", "Otra fuente"],
    ],
    COST_CENTER: [["GENERAL", "Administración general"]],
    POSITION: [
      ["DIRECTOR", "Director"],
      ["MANAGER", "Encargado"],
      ["TECHNICIAN", "Técnico"],
      ["ASSISTANT", "Asistente"],
    ],
    RETURN_REASON: [
      ["END_OF_USE", "Fin de uso"],
      ["EMPLOYEE_EXIT", "Retiro del empleado"],
      ["DAMAGE", "Daño"],
      ["REASSIGNMENT", "Reasignación"],
    ],
    ADJUSTMENT_REASON: [
      ["PHYSICAL_COUNT", "Inventario físico"],
      ["DATA_CORRECTION", "Corrección documentada"],
      ["LOSS", "Pérdida"],
      ["SURPLUS", "Sobrante"],
    ],
  };
  for (const [group, entries] of Object.entries(referenceCatalogs)) {
    for (const [index, [code, name]] of entries.entries()) {
      await prisma.catalogEntry.upsert({
        where: { group_code: { group, code } },
        create: { group, code, name, sortOrder: index },
        update: { name, sortOrder: index },
      });
    }
  }

  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const username = process.env.ADMIN_USERNAME?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (email && username && password) {
    if (
      password.length < 12 ||
      !/[A-Z]/.test(password) ||
      !/[a-z]/.test(password) ||
      !/\d/.test(password) ||
      !/[^A-Za-z0-9]/.test(password)
    )
      throw new Error(
        "ADMIN_PASSWORD debe tener 12 caracteres e incluir mayúscula, minúscula, número y símbolo",
      );
    const role = await prisma.role.findUniqueOrThrow({ where: { code: "SUPERADMIN" } });
    const passwordHash = await bcrypt.hash(password, Number(process.env.BCRYPT_ROUNDS || 12));
    const admin = await prisma.user.upsert({
      where: { email },
      create: {
        firstName: "Administrador",
        lastName: "SIMABI",
        username,
        email,
        passwordHash,
        departmentId: department.id,
        mustChangePassword: true,
      },
      update: { username, status: "ACTIVE", deletedAt: null },
    });
    await prisma.userRole.upsert({
      where: { userId_roleId: { userId: admin.id, roleId: role.id } },
      create: { userId: admin.id, roleId: role.id },
      update: {},
    });
    console.log(`Administrador inicial configurado: ${email}`);
  } else {
    console.log(
      "ADMIN_EMAIL, ADMIN_USERNAME y ADMIN_PASSWORD no están completos; no se creó una cuenta con contraseña predeterminada.",
    );
  }
  console.log(`Seed SIMABI completado: ${allCodes.length} permisos y ${roles.length} roles.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => prisma.$disconnect());
