# Informe técnico de implementación del backend de SIMABI

## Resultado

Se construyó un backend independiente y modular en `simabi-backend`, con persistencia PostgreSQL mediante Prisma. El sistema no usa arreglos en memoria como fuente de datos. Los datos demostrativos del frontend anterior no participan en la API, la autenticación, los saldos ni las reglas de negocio.

## Módulos implementados

1. Autenticación, renovación JWT, sesiones revocables, cambio y recuperación de contraseña.
2. Usuarios, roles, permisos efectivos y revocación de sesiones al cambiar autorizaciones.
3. Dependencias, empleados, proveedores, categorías jerárquicas, marcas, unidades, bodegas y ubicaciones.
4. Catálogos de referencia configurables para estados, tipos, documentos, movimientos, mantenimiento, bajas, financiamiento, centros de costo, puestos y motivos.
5. Adquisiciones y detalles múltiples con NPG/factura únicos, impuestos y totales calculados.
6. Devoluciones a proveedor con límite por incidencias recibidas, anulación y trazabilidad.
7. Recepciones parciales, incidencias y confirmación de ingreso.
8. Bienes individualizados, series, códigos internos/QR, suministros por cantidad y stock mínimo.
9. Kardex y ajustes autorizados.
10. Entregas, confirmación, firma registrada, salidas y devoluciones parciales/totales.
11. Traslados entre responsables, dependencias y ubicaciones con autorización.
12. Préstamos temporales, devolución, incidencias y vencimientos.
13. Mantenimiento y reparación con solicitud, autorización, salida, retorno y costos.
14. Bajas con solicitud, decisión, finalización y bloqueo permanente del bien.
15. Jornadas de inventario físico, conteo, diferencias y ajustes autorizados.
16. Adjuntos seguros y versionados.
17. Notificaciones internas y actualización periódica de alertas operativas.
18. Panel administrativo con indicadores, valor patrimonial, distribuciones, series mensuales y actividad.
19. Trece familias de reportes en JSON, PDF y XLSX.
20. Bitácora inmutable y documentación OpenAPI/Swagger.

## Modelo de datos

Las migraciones crean 39 tablas:

`users`, `roles`, `permissions`, `user_roles`, `role_permissions`, `sessions`, `password_reset_tokens`, `departments`, `employees`, `suppliers`, `categories`, `brands`, `units`, `warehouses`, `locations`, `purchases`, `purchase_details`, `supplier_returns`, `inventory_entries`, `inventory_entry_details`, `inventory_entry_asset_specs`, `assets`, `supplies`, `inventory_movements`, `deliveries`, `delivery_items`, `transfers`, `returns`, `loans`, `maintenance_records`, `disposals`, `physical_inventories`, `physical_inventory_items`, `attachments`, `notifications`, `audit_logs`, `settings`, `catalog_entries` y `sequences`.

El esquema incluye claves foráneas, índices de búsqueda, restricciones únicas, decimales para dinero/cantidades, fechas con zona, eliminación lógica y campos de versión para concurrencia.

## API

La API usa el prefijo `/api/v1`; OpenAPI documenta 88 rutas y 110 operaciones. Los grupos son:

- `/auth`, `/users`, `/roles`, `/permissions`.
- `/catalogs/departments`, `/catalogs/employees`, `/catalogs/suppliers`, `/catalogs/categories`, `/catalogs/brands`, `/catalogs/units`, `/catalogs/warehouses`, `/catalogs/locations`.
- `/reference-catalogs/:group`.
- `/purchases`, `/supplier-returns` y sus acciones de estado.
- `/inventory/entries`, `/inventory/assets`, `/inventory/supplies`, `/inventory/adjustments`, `/inventory/movements`.
- `/deliveries`, `/returns`, `/transfers`, `/loans`, `/maintenance`, `/disposals`, `/physical-inventories` y sus acciones de estado.
- `/attachments`, `/notifications`, `/audit-logs`, `/dashboard`, `/reports`, `/settings`.

La documentación ejecutable queda en `/api/docs` y el documento JSON en `/api/openapi.json`.

## Roles iniciales

- Superadministrador técnico.
- Administrador municipal.
- Encargado de inventario.
- Encargado de adquisiciones.
- Encargado de bodega.
- Jefe de dependencia.
- Auditor.
- Usuario de consulta.

El seed crea permisos de ver, crear, editar, aprobar, confirmar, cancelar, ejecutar, devolver, ajustar, descargar y administrar según el módulo. No existe permiso para editar o borrar la bitácora ni el kardex.

## Reglas de negocio

- NPG único y factura única por proveedor/serie.
- Cantidades y precios positivos; bienes individuales con cantidad entera.
- Totales, impuestos y subtotales calculados por el servidor.
- Edición de compra limitada a borrador/registrada y control optimista de versión.
- Recepción nunca superior a lo pendiente; una confirmación no puede repetirse.
- Una serie no puede repetirse; se permiten bienes sin serie cuando corresponde.
- Existencias nunca negativas y cada variación crea un movimiento.
- Bienes no disponibles no pueden entregarse, prestarse, trasladarse ni darse de baja de forma contradictoria.
- Empleados con bienes asignados no pueden desactivarse.
- Cambios delicados actualizan estado, saldo, movimiento y bitácora en una sola transacción.
- Inventarios físicos solo ajustan existencias después de autorización.
- Bajas son lógicas y el expediente continúa consultable.
- Cambios de contraseña, rol o permisos revocan sesiones para aplicar el nuevo acceso inmediatamente.

## Archivos creados

- Proyecto y configuración: `package.json`, TypeScript, ESLint, Prettier, variables de ejemplo.
- Base de datos: `prisma/schema.prisma`, migración SQL, bloqueo de proveedor y `seed.ts`.
- Aplicación: configuración, middlewares, rutas, módulos, servicios, utilidades y tipos bajo `src`.
- Pruebas: unidades, API pública e integración PostgreSQL aislada bajo `tests`.
- Operación: `Dockerfile`, `docker-compose.yml`, `.dockerignore` y ejemplo Docker.
- Documentación: README, contrato de frontend y este informe.
- Frontend existente: cliente API reutilizable en `app/lib/api-client.ts`.

## Pruebas ejecutadas

- `prisma format`, `prisma validate` y generación del cliente: correctos.
- Compilación TypeScript del backend: correcta.
- ESLint sin advertencias: correcto.
- Prettier: correcto.
- 23 pruebas aprobadas: reglas de compras/recepciones, ciclos de vida, seguridad, regresiones, health y OpenAPI.
- Compilación del frontend existente con el nuevo cliente API: correcta.

Las 3 pruebas de integración PostgreSQL están creadas, pero se omitieron automáticamente en este equipo porque no existe Docker/PostgreSQL ni `TEST_DATABASE_URL`. La protección exige que la URL contenga `test` para evitar pruebas sobre producción.

## Variables necesarias

`DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `FRONTEND_URL`, `UPLOAD_DIR`, `MAX_FILE_SIZE_MB` y las variables de bloqueo/sesión. `ADMIN_EMAIL`, `ADMIN_USERNAME` y `ADMIN_PASSWORD` son opcionales pero necesarias para crear el primer administrador mediante seed. No hay credenciales fijas en el código.

## Ejecución

1. Copiar `.env.docker.example` a `.env` y cambiar secretos.
2. Ejecutar `docker compose up --build -d`.
3. Ejecutar `docker compose exec api npm run seed`.
4. Abrir `http://localhost:4000/api/docs`.
5. Configurar `NEXT_PUBLIC_SIMABI_API_URL=https://dominio-api/api/v1` al desplegar el frontend.

## Pendientes reales dependientes del entorno

- Ejecutar migración, seed y pruebas de integración en PostgreSQL real; el equipo usado para construir la entrega no tiene Docker ni `psql`.
- Desplegar el contenedor en infraestructura HTTPS y configurar la URL pública en el frontend. Sites hospeda la interfaz, pero no un proceso Express/PostgreSQL.
- Conectar el correo institucional para recuperación de contraseña. En desarrollo el token solo se devuelve fuera de producción.
- Sustituir el volumen local por S3/R2/MinIO si se requiere alta disponibilidad, y agregar antivirus institucional.
- Configurar respaldo cifrado, restauración, monitoreo y rotación de secretos.
- Integrar firma electrónica avanzada solo si la municipalidad define proveedor y validez jurídica; la confirmación y fecha de firma operativa ya quedan registradas.

Estos puntos no son simulaciones ni rutas vacías: son integraciones de infraestructura que requieren credenciales, dominio o servicios externos de la municipalidad.
