# Auditoría técnica integral del backend de SIMABI

**Fecha de cierre:** 1 de agosto de 2026  
**Alcance:** backend Express/TypeScript/PostgreSQL/Prisma, contrato de API e integración del frontend existente.  
**Resultado:** el código queda **apto para preproducción controlada**. La autorización final de producción queda condicionada a ejecutar la migración y las pruebas transaccionales en PostgreSQL real, desplegar la API y completar los controles de infraestructura enumerados al final.

## 1. Resumen ejecutivo

La revisión no se limitó a comprobar la compilación. Se inspeccionaron arquitectura, esquema Prisma, migraciones SQL, seed, 39 modelos, 17 enumeraciones, rutas, permisos, validaciones, transacciones, archivos, sesiones, bitácora, consultas, reportes, documentación OpenAPI y el adaptador usado por el frontend.

Se encontraron y corrigieron problemas de lógica, autorización, concurrencia, trazabilidad, compatibilidad y dependencias. Los más relevantes fueron un ciclo de devolución que podía dejar bienes sin continuación formal hacia mantenimiento o baja, falta del expediente de devoluciones a proveedor, cambio de contraseña inicial no forzado por el servidor, protección insuficiente de cuentas administrativas, carreras durante el inventario físico, duplicación concurrente de saldos, unicidad de series sensible a mayúsculas y contexto incompleto en la bitácora.

Después de las correcciones:

- Prisma formatea, valida y genera el cliente correctamente.
- TypeScript, ESLint y Prettier terminan sin errores.
- OpenAPI contiene 88 rutas documentadas y 110 operaciones.
- El backend aprueba 23 pruebas automatizadas; 3 pruebas PostgreSQL quedan creadas y se omiten de forma segura cuando no existe `TEST_DATABASE_URL` aislada.
- El frontend aprueba compilación, lint y 2 pruebas de renderizado/contrato.
- `npm audit` informa 0 vulnerabilidades tanto en backend como en el proyecto frontend, incluidas dependencias de desarrollo.

## 2. Arquitectura y organización revisadas

La separación existente se conservó y reforzó:

- `src/config`: entorno tipado y cliente Prisma.
- `src/middlewares`: autenticación, permisos, validación, carga de archivos y errores.
- `src/modules`: rutas y servicios agrupados por dominio.
- `src/services`: bitácora, notificaciones y contexto de petición.
- `src/utils`: seguridad, archivos, respuestas, secuencias y reglas reutilizables.
- `prisma`: esquema, migraciones y seed idempotente.
- `tests`: pruebas unitarias, API e integración PostgreSQL.

No se encontró una segunda fuente de persistencia ni arreglos en memoria dentro del backend. Las operaciones institucionales usan PostgreSQL a través de Prisma. La API mantiene el prefijo `/api/v1`; `/health`, `/ready`, `/api/docs` y `/api/openapi.json` son superficies operativas separadas.

## 3. Problemas encontrados y correcciones aplicadas

### Severidad alta

1. **Devolución con ciclo de vida bloqueado.** Una devolución destinada a mantenimiento o baja modificaba directamente el estado del bien, pero no creaba el expediente formal correspondiente; después el servicio rechazaba iniciar ese proceso. Ahora la devolución coloca el bien en revisión y exige condición física, desde donde puede abrirse mantenimiento o baja conservando el expediente y la aprobación.
2. **Cambio de contraseña inicial no impuesto en el servidor.** El indicador `mustChangePassword` existía, pero un cliente alternativo podía intentar usar módulos de negocio. El middleware bloquea ahora todas las rutas de negocio con `PASSWORD_CHANGE_REQUIRED`; únicamente permite consultar/cerrar la sesión y cambiar la clave.
3. **Protección parcial de administradores.** Un administrador no superior podía modificar datos sensibles de otra cuenta administrativa aunque no cambiara su rol. Ahora solamente `SUPERADMIN` puede modificar cuentas protegidas `SUPERADMIN` o `ADMIN_MUNICIPAL`.
4. **Carreras en inventario físico.** El conteo, los sobrantes y el cierre podían cruzarse en peticiones simultáneas. Estas operaciones vuelven a comprobar el estado dentro de transacciones serializables y el cierre queda auditado.
5. **Riesgo de saldos duplicados.** Dos recepciones simultáneas podían crear dos filas para el mismo suministro, bodega y ubicación. Se añadió unicidad compuesta en base de datos y se mantuvieron las operaciones de saldo dentro de transacciones.
6. **Unicidad de series incompleta.** PostgreSQL podía aceptar la misma serie con diferencias de mayúsculas. La migración agrega un índice único parcial sobre la serie normalizada, sin impedir bienes legítimos sin serie.

### Severidad media

1. **Devoluciones a proveedor sin expediente propio.** Se añadió `supplier_returns`, validación del máximo retornable según cantidades dañadas/rechazadas, creación y anulación transaccional, permisos, adjuntos, bitácora, consulta, reporte y OpenAPI.
2. **Permisos demasiado amplios sobre catálogos.** Roles operativos heredaban administración global de catálogos. El seed fue reducido a permisos específicos; conservan consulta y solo administran los catálogos relacionados con su función.
3. **Bitácora sin origen uniforme.** Las llamadas de negocio ya registraban usuario y cambios, pero no todas recibían IP y agente de usuario. Se incorporó contexto por petición con `AsyncLocalStorage`; las 61 llamadas de escritura heredan estos datos automáticamente. El cierre de sesión también se audita.
4. **Alertas incompletas.** Se agregaron préstamos vencidos, documentos NPG/factura faltantes y cuentas bloqueadas. La selección de destinatarios respeta permiso efectivo y, para jefaturas, dependencia.
5. **Consultas masivas de alertas.** La regeneración de notificaciones dejó de trabajar sin límite: pagina por lotes, limita las fuentes y conserva claves de deduplicación. El marcado de préstamos vencidos es transaccional y auditado como proceso del sistema.
6. **Trazabilidad dependiente solo de la aplicación.** La migración de endurecimiento añade restricciones SQL para importes, cantidades, estados, fechas y datos obligatorios de anulación/confirmación/decisión. También protege bitácora y kardex con disparadores contra modificación o eliminación.
7. **Desajustes del frontend.** El adaptador trataba todo traslado no anulado como completado y los formularios usaban una fecha fija. Se mapearon `REQUESTED`, `AUTHORIZED`, `COMPLETED`, `REJECTED` y `CANCELLED`, y las fechas operativas se calculan en la zona `America/Guatemala`.
8. **Dependencias vulnerables o desactualizadas.** Se actualizaron Prisma, Multer, rate limiting, Vitest, Next, React, Vite, Wrangler y dependencias transitivas. Los dos proyectos reportan cero vulnerabilidades con `npm audit`.

## 4. Base de datos

El esquema contiene claves foráneas explícitas, borrado lógico en los catálogos y entidades que lo requieren, marcas de cancelación para documentos transaccionales, campos de versión y fechas con zona. Los movimientos, bajas y auditorías permanecen consultables; no existen endpoints normales para borrar kardex o bitácora.

La segunda migración agrega, entre otros controles:

- cantidades, costos, existencias y versiones no negativos;
- coherencia de total de compra;
- exactamente un bien o suministro por movimiento/entrega/devolución;
- evidencia obligatoria de cancelación, recepción, entrega, préstamo, traslado, mantenimiento, baja e inventario físico;
- una sola identidad por renglón de inventario físico;
- índices únicos parciales para bienes, suministros y códigos inesperados contados;
- índices de consulta por bodega, dependencia, responsable, categoría, ubicación, estado y fechas.

No se detectaron tablas duplicadas después de retirar una relación accidental de devolución a proveedor con categoría. El modelo final contiene 39 tablas funcionales, incluida `supplier_returns`.

## 5. Endpoints y contrato

Todas las rutas de negocio se montan detrás de autenticación global. Cada operación delicada añade el permiso específico requerido, valida parámetros UUID, cuerpo, consulta y archivos, y delega la transición al servicio. Los errores siguen un sobre uniforme:

```json
{
  "success": false,
  "error": {
    "code": "INVALID_STATE",
    "message": "La operación no es válida en el estado actual"
  }
}
```

Los listados relevantes aplican paginación y límites. Los detalles sensibles de autenticación, hashes de contraseñas, tokens de recuperación y sesiones no se exponen. Swagger/OpenAPI incluye el bootstrap del frontend, detalle de suministros y devoluciones a proveedor.

## 6. Reglas de negocio verificadas

- **Compras:** NPG único, factura/serie única por proveedor, valores positivos, totales recalculados, versión optimista, registro/confirmación/anulación y trazabilidad.
- **Recepciones:** recepción parcial, faltantes, dañados, rechazados, seriales, confirmación única, creación separada de bienes y existencias.
- **Inventario:** saldo no negativo, ajuste autorizado, reserva, traslado, filtros y kardex por cada cambio.
- **Entregas y devoluciones:** disponibilidad revalidada dentro de transacción, cantidades parciales, firma/confirmación, cancelación y destinos coherentes.
- **Traslados:** solicitante y autorizador distintos, reserva temporal del bien y aplicación final de responsable/dependencia/ubicación.
- **Préstamos:** fechas coherentes, bloqueo del bien, vencimiento, devolución, condición e incidentes.
- **Mantenimiento:** solicitud, autorización separada, inicio, retorno, costo, condición y restauración de estado.
- **Bajas:** solicitud, aprobación separada, rechazo con restauración, finalización irreversible sin borrado físico.
- **Inventario físico:** ámbito obligatorio, conteos únicos, sobrantes, cierre, ajustes autorizados y bitácora.
- **Empleados:** no se pueden desactivar mientras conserven bienes o préstamos abiertos.

Las máquinas de estado se centralizaron en reglas reutilizables y tienen pruebas de transiciones permitidas y rechazadas.

## 7. Seguridad

Se verificaron JWT de acceso y renovación con secretos distintos, sesiones revocables, hashing bcrypt, bloqueo por intentos, revocación al cambiar contraseña/roles/permisos, CORS restringible, Helmet, límites de petición y de inicio de sesión, nombres de archivo seguros, verificación por firma mágica, hash SHA-256 y límites de tamaño.

Prisma parametriza las consultas normales. El SQL manual está limitado a migraciones o consultas internas sin concatenar entrada del usuario. Las variables sensibles solo aparecen como ejemplos; `.env`, cargas y compilados están excluidos del repositorio.

El soporte de proxy ahora es configurable con `TRUST_PROXY_HOPS`; debe coincidir exactamente con la topología del balanceador para conservar IP real sin aceptar cabeceras falsificadas.

## 8. Rendimiento y concurrencia

- Los listados usan paginación y ordenamiento.
- Las operaciones que cambian saldo o estado usan transacciones, varias con aislamiento serializable.
- Los totales se calculan en servidor con `Decimal`.
- Se añadieron índices compuestos para filtros frecuentes.
- La generación de notificaciones se procesa en lotes y evita N+1 de permisos/destinatarios.
- El bootstrap del frontend tiene límites defensivos para impedir respuestas ilimitadas.

Para volúmenes institucionales grandes, la siguiente evolución del frontend debe reemplazar el bootstrap monolítico por carga paginada por pantalla; el backend ya ofrece los endpoints paginados necesarios.

## 9. Integración con el frontend

El cliente maneja inicio/cierre de sesión, renovación única ante `401`, contraseña inicial obligatoria, permisos efectivos y carga institucional por `/frontend/bootstrap`. Se corrigieron estados de traslado y fechas dinámicas.

El sitio publicado continúa funcionando como demostración autónoma mientras no exista `NEXT_PUBLIC_SIMABI_API_URL`. Al configurar una API pública, autenticación, permisos y lectura quedan conectados. La sustitución completa del reductor demostrativo por comandos remotos de escritura debe realizarse durante el despliegue conjunto, porque varios formularios actuales todavía simplifican datos que el backend exige como identificadores institucionales (por ejemplo ubicación de destino, usuario autorizador, rol UUID y detalle por renglón de inventario físico). No se presenta esa simulación como persistencia real.

## 10. Pruebas y verificaciones

Ejecutadas correctamente en este equipo:

- `prisma format`, `prisma validate` y `prisma generate`;
- compilación TypeScript;
- ESLint sin advertencias;
- Prettier sin diferencias;
- 23 pruebas backend aprobadas;
- 2 pruebas frontend aprobadas;
- compilación de producción del frontend;
- auditoría de dependencias de producción y desarrollo: 0 vulnerabilidades en ambos proyectos;
- revisión de rutas OpenAPI: 88 rutas y 110 operaciones.

Las 3 pruebas PostgreSQL están implementadas pero no se ejecutaron porque el equipo de auditoría no dispone de Docker, cliente `psql` ni `TEST_DATABASE_URL`. Incluyen comprobación de restricciones/índices/disparadores y un flujo integral de compra, recepción, entrega, devolución, traslado, mantenimiento, préstamo y baja con validación final del kardex. El guardado de pruebas impide usar una base cuyo nombre no contenga explícitamente `test`.

## 11. Archivos y módulos principales creados o ampliados

- `prisma/migrations/202608010002_integrity_hardening/migration.sql`.
- `src/modules/purchases/supplier-return.routes.ts`.
- `src/modules/operations/operation.rules.ts`.
- `src/modules/integration/frontend.routes.ts`.
- `src/services/request-context.ts`.
- `src/utils/file-validation.ts`.
- `tests/integration/critical-workflow.test.ts`.
- `tests/unit/audit-regressions.test.ts`.
- `app/lib/backend-adapter.ts`.

También se modificaron esquema, seed, rutas, servicios, middlewares, OpenAPI, notificaciones, cliente de API, tipos y pantalla principal.

## 12. Preparación para producción y pendientes externos

**Nivel actual: preproducción avanzada, condicionado.** El backend es consistente y mantenible en revisión estática y pruebas sin base. No debe declararse certificado para producción municipal hasta completar en un entorno controlado:

1. Crear PostgreSQL aislado, aplicar ambas migraciones, ejecutar seed y las 3 pruebas de integración.
2. Desplegar API detrás de TLS y red privada hacia PostgreSQL; configurar CORS y `TRUST_PROXY_HOPS` exactos.
3. Guardar secretos en un gestor institucional y rotarlos; no reutilizar los ejemplos.
4. Configurar respaldos cifrados y demostrar una restauración.
5. Sustituir el volumen local de adjuntos por S3/R2/MinIO si se requiere alta disponibilidad y añadir antivirus.
6. Integrar correo institucional para recuperación de contraseña.
7. Centralizar logs, métricas, alertas y retención de evidencias.
8. Completar el adaptador de escritura del frontend y una prueba de aceptación extremo a extremo contra la API desplegada.
9. Definir con asesoría jurídica si la confirmación registrada es suficiente o si se requiere firma electrónica avanzada.

Estos pendientes dependen de infraestructura, credenciales, políticas y decisiones municipales; no corresponden a rutas vacías ocultas. Hasta cumplirlos, el paquete debe tratarse como candidato de preproducción, no como autorización formal de puesta en marcha.
