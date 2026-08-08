# Contrato de integración del frontend de SIMABI

La URL base de desarrollo es `http://localhost:4000/api/v1`. En producción debe configurarse como variable pública del frontend, por ejemplo `NEXT_PUBLIC_SIMABI_API_URL` o `VITE_SIMABI_API_URL`, sin escribir la dirección directamente en los componentes.

## Sesión

1. `POST /auth/login` recibe `{ "identifier": "usuario o correo", "password": "..." }`.
2. La respuesta contiene `accessToken`, `refreshToken`, usuario, roles y permisos.
3. Las peticiones privadas envían `Authorization: Bearer <accessToken>`.
4. Ante un `401`, el cliente intenta una sola vez `POST /auth/refresh` y repite la petición original.
5. `POST /auth/logout` revoca la sesión en base de datos. El cliente elimina ambos tokens.
6. Un cambio de rol o contraseña revoca las sesiones afectadas, para que los permisos visuales y reales no diverjan.
7. Si `user.mustChangePassword` es verdadero, el servidor responde `PASSWORD_CHANGE_REQUIRED` en todos los módulos de negocio. El cliente debe mostrar el formulario obligatorio y ejecutar `POST /auth/change-password` antes de cargar datos.

El frontend puede ocultar botones según `permissions`, pero el backend vuelve a validar cada acción. Un botón oculto nunca sustituye el control de permisos del servidor.

## Respuestas

Éxito:

```json
{ "success": true, "data": {}, "meta": { "page": 1, "pageSize": 20, "total": 42, "totalPages": 3 } }
```

Error:

```json
{ "success": false, "error": { "code": "INSUFFICIENT_STOCK", "message": "Existencias insuficientes" } }
```

El cliente debe mostrar `error.message`. Los códigos permiten decidir si refrescar la sesión, actualizar una pantalla por conflicto o destacar campos inválidos.

## Cliente TypeScript mínimo

```ts
const API_URL = process.env.NEXT_PUBLIC_SIMABI_API_URL!;

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const accessToken = sessionStorage.getItem("simabi.accessToken");
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...init.headers,
    },
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error?.message ?? "No fue posible completar la operación");
  return payload.data as T;
}
```

Los adjuntos usan `FormData`; en ese caso no se debe fijar manualmente `Content-Type`. Las exportaciones PDF/XLSX deben leerse como `Blob`.

## Correspondencia funcional

| Pantalla                 | API principal                      |
| ------------------------ | ---------------------------------- |
| Panel                    | `/dashboard`                       |
| Carga inicial autorizada | `/frontend/bootstrap`              |
| Adquisiciones            | `/purchases`                       |
| Devoluciones a proveedor | `/supplier-returns`                |
| Recepciones              | `/inventory/entries`               |
| Inventario / bienes      | `/inventory/assets`                |
| Existencias              | `/inventory/supplies`              |
| Kardex                   | `/inventory/movements`             |
| Entregas y devoluciones  | `/deliveries`, `/returns`          |
| Traslados                | `/transfers`                       |
| Préstamos                | `/loans`                           |
| Mantenimiento            | `/maintenance`                     |
| Bajas                    | `/disposals`                       |
| Inventario físico        | `/physical-inventories`            |
| Catálogos                | `/catalogs/*`                      |
| Usuarios y permisos      | `/users`, `/roles`, `/permissions` |
| Reportes                 | `/reports/:type`                   |
| Bitácora                 | `/audit-logs`                      |

La referencia interactiva completa está en `/api/docs` y la definición OpenAPI en `/api/openapi.json`.

## Campos que no deben simplificarse al conectar escrituras

- Una entrega requiere `destinationLocationId` y cada renglón debe indicar exactamente `assetId` o `supplyId`.
- Un traslado se crea solicitado; otro usuario lo autoriza y luego se completa. No debe mostrarse como completado al crear la solicitud.
- Un ajuste usa el UUID de `authorizedById`, no el nombre escrito del autorizador.
- Un usuario nuevo requiere contraseña temporal y UUID de rol; el servidor obliga a cambiar la clave en el primer acceso.
- El inventario físico registra cada bien, suministro o sobrante como un renglón individual antes del cierre.
- Una devolución a proveedor indica `purchaseDetailId`, cantidad, motivo y observaciones; el servidor impide exceder lo dañado/rechazado aún pendiente.

El frontend demostrativo puede seguir usando datos locales cuando la variable de API no está definida. Cuando existe `NEXT_PUBLIC_SIMABI_API_URL`, una acción no debe anunciar persistencia institucional hasta recibir éxito del endpoint y volver a sincronizar el registro.
