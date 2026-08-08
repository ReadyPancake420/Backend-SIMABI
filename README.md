# Backend de SIMABI

API transaccional para el Sistema Municipal de Administración de Bienes e Inventarios. Usa Node.js, Express, TypeScript, PostgreSQL, Prisma, JWT, bcrypt, Zod y Multer. No utiliza arreglos en memoria ni almacenamiento simulado: los registros operativos, permisos, sesiones, movimientos y bitácora se persisten en PostgreSQL.

## Funcionalidad implementada

- Autenticación con acceso y renovación JWT, sesiones revocables, cierre de sesión, cambio y recuperación de contraseña.
- Bloqueo temporal después de intentos fallidos; contraseñas con bcrypt y política mínima de seguridad.
- Usuarios, ocho roles iniciales y permisos granulares por acción.
- Catálogos con activación/desactivación lógica: dependencias, empleados, proveedores, categorías/subcategorías, marcas, unidades, bodegas y ubicaciones.
- Adquisiciones con NPG único, factura única por proveedor, múltiples productos, impuestos, totales calculados en servidor, confirmación, anulación y control de versión.
- Devoluciones a proveedor limitadas a cantidades dañadas o rechazadas, con anulación, adjuntos, reporte y trazabilidad.
- Recepción parcial, incidencias, fichas individuales, series únicas, generación de códigos/QR e ingreso transaccional al inventario.
- Bienes y suministros separados, existencias, stock mínimo, ajustes autorizados y kardex inmutable.
- Entregas múltiples, confirmación, devolución total/parcial, traslados aprobables, préstamos y detección de vencimientos.
- Mantenimiento, reparación, bajas autorizadas e inventarios físicos con ajustes autorizados.
- Adjuntos locales validados, nombre seguro, hash SHA-256, reemplazo versionado y descarga con permisos.
- Panel basado en datos reales, notificaciones, reportes JSON/PDF/XLSX y bitácora de seguridad/negocio.
- OpenAPI/Swagger, migración inicial, seed idempotente, pruebas y contenedores.

## Inicio rápido con Docker

Requiere Docker Engine/Desktop con Compose.

1. Copie `.env.docker.example` a `.env`.
2. Cambie las dos claves JWT, la clave de PostgreSQL y la contraseña inicial.
3. Ejecute:

```bash
docker compose up --build -d
docker compose exec api npm run seed
```

La API queda en `http://localhost:4000`, Swagger en `http://localhost:4000/api/docs` y el estado en `http://localhost:4000/health`.

No hay una contraseña fija dentro del repositorio. El administrador inicial solo se crea si `ADMIN_EMAIL`, `ADMIN_USERNAME` y `ADMIN_PASSWORD` están completos; deberá cambiar su clave en el primer acceso.

## Instalación sin Docker

Requiere Node.js 20.18 o posterior y PostgreSQL 16 recomendado.

```bash
npm install
copy .env.example .env
npm run prisma:generate
npm run prisma:deploy
npm run seed
npm run dev
```

En PowerShell use `Copy-Item .env.example .env`. Para una base nueva en desarrollo puede usar `npm run prisma:migrate` en lugar de `prisma:deploy`.

## Configuración

| Variable                                    | Uso                                                    |
| ------------------------------------------- | ------------------------------------------------------ |
| `DATABASE_URL`                              | Conexión PostgreSQL de la aplicación                   |
| `TEST_DATABASE_URL`                         | Base aislada cuyo nombre debe incluir `test`           |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET`  | Secretos distintos de al menos 32 caracteres           |
| `FRONTEND_URL`                              | Orígenes CORS separados por coma                       |
| `TRUST_PROXY_HOPS`                          | Saltos de proxy confiables; `0` si no existe proxy     |
| `UPLOAD_DIR` / `MAX_FILE_SIZE_MB`           | Archivos y límite de carga                             |
| `LOGIN_MAX_ATTEMPTS` / `LOGIN_LOCK_MINUTES` | Protección de acceso                                   |
| `ADMIN_*`                                   | Creación opcional del primer superadministrador        |
| `TIMEZONE`                                  | Zona institucional; predeterminada `America/Guatemala` |

Nunca suba `.env`, respaldos de base, tokens ni archivos cargados al repositorio.

## Comandos de control

```bash
npm run build
npm run lint
npm test
npm run test:integration
npm run format:check
npm run prisma:generate
npx prisma validate
npm audit --audit-level=moderate
```

Las pruebas de integración solo se activan cuando `TEST_DATABASE_URL` apunta claramente a una base aislada. Antes de ejecutarlas aplique la migración y el seed sobre esa base.

## Reglas de integridad

- La confirmación de recepción, entrega, devolución, traslado, préstamo, mantenimiento, baja y ajuste ejecuta estado, saldo, movimiento y bitácora dentro de una transacción.
- `Decimal` se utiliza para dinero y cantidades; el servidor recalcula todos los totales.
- `version` y transacciones serializables protegen los saldos y las recepciones frente a operaciones simultáneas.
- Los registros históricos no se eliminan físicamente. Usuarios normales no tienen endpoints para modificar la bitácora o el kardex.
- Un empleado con bienes pendientes no puede desactivarse.
- Un bien no disponible, prestado, trasladándose, en mantenimiento o dado de baja no puede entregarse.
- Las series, NPG, códigos e identificadores de factura definidos como únicos se respaldan también con restricciones de base de datos.

## API y frontend

Todas las rutas de negocio comienzan en `/api/v1`. Consulte [docs/frontend-contract.md](docs/frontend-contract.md) para sesión, respuestas, manejo de errores y correspondencia con las pantallas actuales. Swagger sirve como catálogo ejecutable de los endpoints.

El resultado detallado de la revisión de arquitectura, seguridad, base de datos, lógica, rendimiento, integración y pruebas se encuentra en [docs/AUDITORIA-TECNICA-2026-08-01.md](docs/AUDITORIA-TECNICA-2026-08-01.md).

El frontend publicado en Sites necesita una URL HTTPS pública para esta API. Sites hospeda la interfaz, no el proceso Express/PostgreSQL; despliegue este backend en una plataforma para contenedores o Node/PostgreSQL y configure esa URL en el frontend. Mantenga CORS restringido al dominio municipal.

## Almacenamiento y producción

El adaptador entregado almacena archivos en el volumen `uploads`. Para alta disponibilidad, sustituya el almacenamiento físico por S3/R2/MinIO conservando el modelo `Attachment`, hashes y permisos. También quedan como integraciones externas de producción el envío de correo para recuperación, firma electrónica avanzada, antivirus de archivos y respaldos automatizados.

Antes de uso institucional:

- coloque API y PostgreSQL en una red privada con TLS;
- use un gestor de secretos y rote claves;
- programe respaldos cifrados y pruebe restauraciones;
- limite privilegios del usuario PostgreSQL;
- centralice logs, métricas y alertas;
- conecte un servicio de correo para no exponer tokens de recuperación;
- ejecute las pruebas de integración contra PostgreSQL real en CI.

## Estructura

```text
prisma/                 esquema, migraciones y seed
src/config/             entorno y cliente PostgreSQL
src/middlewares/        autenticación, permisos, errores, validación y archivos
src/modules/            módulos funcionales y rutas
src/services/           bitácora y servicios compartidos
src/utils/              seguridad, respuestas, secuencias y estados
tests/                  reglas unitarias, API e integración PostgreSQL
docs/                   contrato de integración
uploads/                volumen local de documentos (sin archivos en Git)
```
