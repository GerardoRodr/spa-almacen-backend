# Modulo 03 - Almacenes, Stock y Alertas (Warehouses)

## 1. Descripcion General
El modulo de almacenes gestiona las ubicaciones de almacenamiento de la empresa:
- **Almacen Central (`CENTRAL`):** Centro logistico principal donde ingresan las compras directas de proveedores y se custodian los insumos de uso corporativo.
- **Almacenes de Obra (`PROJECT_SITE`):** Caseta temporal instalada en el frente de obra, vinculada opcionalmente a un proyecto especifico (`projectId`).

Ademas, este modulo expone el stock en piso en tiempo real y el monitoreo de alertas de reposicion por debajo del umbral minimo configurado.

- **Ruta Base:** `/api/v1/warehouses`
- **Entidades Vinculadas:** `Warehouse`, `Stock`, `Item`, `Project`, `UserWarehouse`

---

## 2. Endpoints

### 2.1 Listar Almacenes Accesibles
Retorna los almacenes a los que el usuario tiene acceso.
- Si el solicitante tiene rol `ADMIN` o `MODERATOR`, retorna todos los almacenes registrados en el sistema.
- Si el solicitante tiene rol `WAREHOUSE_KEEPER`, retorna unicamente los almacenes autorizados en su perfil.

- **Metodo:** `GET`
- **Ruta:** `/api/v1/warehouses`
- **Acceso:** Protegido (`ADMIN`, `MODERATOR` o `WAREHOUSE_KEEPER`)
- **Cabeceras:**
  - `Authorization: Bearer <accessToken>`

#### Respuestas
**200 OK - Listado de almacenes:**
```json
[
  {
    "id": "22222222-2222-2222-2222-222222222222",
    "name": "Almacen Central Lima",
    "type": "CENTRAL",
    "isTemporary": false,
    "isActive": true,
    "projectId": null,
    "createdAt": "2026-09-20T22:55:00.000Z",
    "_count": {
      "stocks": 142
    }
  },
  {
    "id": "44444444-4444-4444-4444-444444444444",
    "name": "Almacen Obra San Isidro",
    "type": "PROJECT_SITE",
    "isTemporary": true,
    "isActive": true,
    "projectId": "77777777-7777-7777-7777-777777777777",
    "createdAt": "2026-09-21T10:00:00.000Z",
    "_count": {
      "stocks": 35
    }
  }
]
```

---

### 2.2 Listar Almacenes Disponibles para Proyecto
Retorna los almacenes de obra (`PROJECT_SITE`) que se encuentran activos (`isActive: true`) y aun no han sido vinculados a ningun proyecto (`projectId: null`), ordenados alfabeticamente por nombre. Se utiliza al crear o editar proyectos civiles para ofrecer sedes de caseta disponibles.

- **Metodo:** `GET`
- **Ruta:** `/api/v1/warehouses/available-for-project`
- **Acceso:** Protegido (`ADMIN` o `MODERATOR`)
- **Cabeceras:**
  - `Authorization: Bearer <accessToken_admin>`

*Nota de Enrutamiento:* Esta ruta estatica se registra antes de `GET /api/v1/warehouses/:id` para evitar colisiones con el parametro dinamico `:id`.

#### Respuestas
**200 OK - Listado de almacenes disponibles:**
```json
[
  {
    "id": "55555555-5555-5555-5555-555555555555",
    "name": "Almacen Obra Puente Sur",
    "type": "PROJECT_SITE",
    "isTemporary": true,
    "isActive": true,
    "projectId": null,
    "createdAt": "2026-11-20T14:00:00.000Z",
    "updatedAt": "2026-11-20T14:00:00.000Z"
  }
]
```

**403 Forbidden - Rol sin autorizacion (ej. `WAREHOUSE_KEEPER`):**
```json
{
  "statusCode": 403,
  "message": "Forbidden resource",
  "error": "Forbidden"
}
```

---

### 2.3 Crear Nuevo Almacen
Registra una nueva sede de almacenamiento en el sistema. Permite vincular un proyecto civil para almacenes temporales de obra.

- **Metodo:** `POST`
- **Ruta:** `/api/v1/warehouses`
- **Acceso:** Protegido (`ADMIN` o `MODERATOR`)
- **Cabeceras:**
  - `Authorization: Bearer <accessToken_admin>`
  - `Content-Type: application/json`

#### Request Body (`CreateWarehouseDto`)
| Campo | Tipo | Obligatorio | Descripcion |
|---|---|---|---|
| `name` | string | Si | Nombre descriptivo del almacen. |
| `type` | `CENTRAL` \| `PROJECT_SITE` | Si | Tipo de almacen logistico o caseta de obra. |
| `isTemporary` | boolean | No | Marca si es caseta desmontable (por defecto: `false`). |
| `isActive` | boolean | No | Estado de operatividad (por defecto: `true`). |
| `projectId` | string (UUID) | No | Identificador del proyecto civil asociado. |

**Ejemplo de Peticion:**
```json
{
  "name": "Almacen Obra Puente Miraflores",
  "type": "PROJECT_SITE",
  "isTemporary": true,
  "isActive": true,
  "projectId": "88888888-8888-8888-8888-888888888888"
}
```

#### Respuestas
**201 Created - Almacen creado:**
```json
{
  "id": "99999999-9999-9999-9999-999999999999",
  "name": "Almacen Obra Puente Miraflores",
  "type": "PROJECT_SITE",
  "isTemporary": true,
  "isActive": true,
  "projectId": "88888888-8888-8888-8888-888888888888",
  "createdAt": "2026-09-23T12:10:00.000Z",
  "updatedAt": "2026-09-23T12:10:00.000Z"
}
```

**409 Conflict - Nombre o proyecto ya asociado:**
```json
{
  "statusCode": 409,
  "message": "Ya existe un almacen con el nombre Almacen Obra Puente Miraflores o el proyecto ya tiene un almacen asignado",
  "error": "Conflict"
}
```

---

### 2.4 Obtener Detalle de un Almacen
Consulta la ficha tecnica de un almacen por su identificador. Si el usuario es `WAREHOUSE_KEEPER`, se valida mediante `WarehouseAccessGuard` que tenga asignado dicho almacen.

- **Metodo:** `GET`
- **Ruta:** `/api/v1/warehouses/:id`
- **Acceso:** Protegido (`ADMIN`, `MODERATOR` o `WAREHOUSE_KEEPER` asignado)
- **Cabeceras:**
  - `Authorization: Bearer <accessToken>`

#### Parametros
- `id` (URL Path): UUID del almacen.

#### Respuestas
**200 OK - Almacen encontrado:**
```json
{
  "id": "44444444-4444-4444-4444-444444444444",
  "name": "Almacen Obra San Isidro",
  "type": "PROJECT_SITE",
  "isTemporary": true,
  "isActive": true,
  "projectId": "77777777-7777-7777-7777-777777777777",
  "project": {
    "id": "77777777-7777-7777-7777-777777777777",
    "name": "Residencial Las Palmeras - San Isidro",
    "budgetCode": "S10-OBRA-2026-01",
    "status": "ACTIVE"
  },
  "_count": {
    "stocks": 35
  }
}
```

**403 Forbidden - Sin autorizacion para este almacen:**
```json
{
  "statusCode": 403,
  "message": "No tiene permisos para operar en el almacen especificado",
  "error": "Forbidden"
}
```

---

### 2.5 Actualizar Almacen
Modifica nombre, estado o proyecto vinculado de una instalacion.

- **Metodo:** `PUT`
- **Ruta:** `/api/v1/warehouses/:id`
- **Acceso:** Protegido (`ADMIN` o `MODERATOR`)
- **Cabeceras:**
  - `Authorization: Bearer <accessToken_admin>`
  - `Content-Type: application/json`

#### Parametros
- `id` (URL Path): UUID del almacen.

#### Request Body (`UpdateWarehouseDto`)
| Campo | Tipo | Obligatorio | Descripcion |
|---|---|---|---|
| `name` | string | No | Nuevo nombre del almacen. |
| `isTemporary` | boolean | No | Es caseta temporal de obra. |
| `isActive` | boolean | No | Habilitado o deshabilitado. |

**Ejemplo de Peticion:**
```json
{
  "name": "Almacen Obra San Isidro - Etapa II",
  "isActive": true
}
```

#### Respuestas
**200 OK - Actualizado correctamente:**
```json
{
  "id": "44444444-4444-4444-4444-444444444444",
  "name": "Almacen Obra San Isidro - Etapa II",
  "type": "PROJECT_SITE",
  "isTemporary": true,
  "isActive": true,
  "projectId": "77777777-7777-7777-7777-777777777777",
  "updatedAt": "2026-09-23T12:12:00.000Z"
}
```

---

### 2.6 Consultar Existencias de Stock
Retorna el inventario en piso del almacen con filtro opcional por termino de busqueda y tipo de item.
Aplica `CostMaskingInterceptor` para proteger costos financieros ante usuarios de caseta. Las cantidades fisicas (`physicalQty`, `reservedQty`, `loanedQty`) se preservan de forma estricta como instancias escalares y nunca se desglosan en estructuras de objeto, garantizando que el almacenero consulte existencias legitimas sin bloqueos tecnicos.

- **Metodo:** `GET`
- **Ruta:** `/api/v1/warehouses/:id/stock`
- **Acceso:** Protegido (`ADMIN`, `MODERATOR` o `WAREHOUSE_KEEPER` asignado)
- **Cabeceras:**
  - `Authorization: Bearer <accessToken>`

#### Parametros
- `id` (URL Path): UUID del almacen.
- `search` (Query Param, opcional): Termino de texto para filtrar por SKU o nombre de item.
- `type` (Query Param, opcional): `CONSUMABLE`, `TOOL`, `EQUIPMENT`, `MACHINERY`, `SERVICE` o `LABOR`.

**Ejemplo de URL con filtros:**
```http
GET /api/v1/warehouses/44444444-4444-4444-4444-444444444444/stock?search=cemento&type=CONSUMABLE
```

#### Respuestas Segun Rol

**Respuesta para ADMIN (Incluye costo promedio `averageCost` en Soles sin IGV):**
```json
[
  {
    "id": "stock-uuid-1",
    "warehouseId": "44444444-4444-4444-4444-444444444444",
    "itemId": "item-uuid-cemento",
    "physicalQty": "250.0000",
    "reservedQty": "0.0000",
    "loanedQty": "0.0000",
    "averageCost": "28.5000",
    "item": {
      "id": "item-uuid-cemento",
      "sku": "CEM-PORT-T1",
      "name": "Cemento Portland Tipo I (Bolsa 42.5 kg)",
      "baseUnit": "BOLSA",
      "type": "CONSUMABLE",
      "minStockAlert": "50.0000"
    }
  }
]
```

**Respuesta para WAREHOUSE_KEEPER (Costo enmascarado por `CostMaskingInterceptor`):**
```json
[
  {
    "id": "stock-uuid-1",
    "warehouseId": "44444444-4444-4444-4444-444444444444",
    "itemId": "item-uuid-cemento",
    "physicalQty": "250.0000",
    "reservedQty": "0.0000",
    "loanedQty": "0.0000",
    "item": {
      "id": "item-uuid-cemento",
      "sku": "CEM-PORT-T1",
      "name": "Cemento Portland Tipo I (Bolsa 42.5 kg)",
      "baseUnit": "BOLSA",
      "type": "CONSUMABLE",
      "minStockAlert": "50.0000"
    }
  }
]
```

---

### 2.7 Consultar Alertas de Stock Minimo
Determina y lista de manera reactiva todos los insumos fisicos activos (excluye `SERVICE` y `LABOR`) cuyo stock fisico (`physicalQty`) es menor o igual al umbral minimo configurado (`minStockAlert`), indicando la cantidad faltante para reposicion inmediata.

- **Metodo:** `GET`
- **Ruta:** `/api/v1/warehouses/:id/alerts`
- **Acceso:** Protegido (`ADMIN`, `MODERATOR` o `WAREHOUSE_KEEPER` asignado)
- **Cabeceras:**
  - `Authorization: Bearer <accessToken>`

#### Parametros
- `id` (URL Path): UUID del almacen.

#### Respuestas
**200 OK - Listado de alertas:**
```json
[
  {
    "stockId": "stock-uuid-1",
    "warehouseId": "44444444-4444-4444-4444-444444444444",
    "itemId": "item-uuid-cemento",
    "sku": "CEM-PORT-T1",
    "name": "Cemento Portland Tipo I (Bolsa 42.5 kg)",
    "baseUnit": "BOLSA",
    "type": "CONSUMABLE",
    "physicalQty": 15,
    "minStockAlert": 50,
    "deficitQty": 35
  },
  {
    "stockId": "stock-uuid-2",
    "warehouseId": "44444444-4444-4444-4444-444444444444",
    "itemId": "item-uuid-disco",
    "sku": "HERR-DISC-07",
    "name": "Disco de Corte Diamantado 7 pulg",
    "baseUnit": "UND",
    "type": "TOOL",
    "physicalQty": 2,
    "minStockAlert": 10,
    "deficitQty": 8
  }
]
```

---

### 2.8 Actualizar Manualmente Valoracion de Stock (CPP)
Permite al Administrador corporativo fijar o actualizar el Costo Promedio Ponderado (`averageCost`) de un insumo especifico en una sede determinada. Se utiliza para valorizar contablemente inventarios fisicos levantados en caseta a costo cero o para corregir desviaciones de costeo.

- **Metodo:** `PATCH`
- **Ruta:** `/api/v1/warehouses/:id/stock/:itemId/valuation`
- **Acceso:** Protegido (`ADMIN` o `MODERATOR`)
- **Cabeceras:**
  - `Authorization: Bearer <accessToken_admin>`
  - `Content-Type: application/json`

#### Parametros de Ruta
- `id` (URL Path): UUID del almacen.
- `itemId` (URL Path): UUID del item cuyo CPP se desea valorizar.

#### Request Body (`UpdateStockValuationDto`)
| Campo | Tipo | Obligatorio | Descripcion |
|---|---|---|---|
| `averageCost` | number | Si | Nuevo costo promedio ponderado en Soles (PEN) sin IGV (minimo 0). |

**Reglas de Negocio:**
- Exclusivo para `ADMIN` y `MODERATOR`. Almaceneros de caseta no tienen acceso a esta operacion ni pueden alterar la valoracion contable.
- Si el insumo no tiene registro de `Stock` preexistente en la sede, el sistema lo crea automaticamente con `physicalQty: 0`, `reservedQty: 0`, `loanedQty: 0` y el `averageCost` enviado.
- No altera las existencias fisicas ni genera un movimiento de salida o entrada; actualiza directamente la capa de valoracion del stock para futuros calculos de CPP y consumos.

**Ejemplo de Peticion:**
```http
PATCH /api/v1/warehouses/44444444-4444-4444-4444-444444444444/stock/item-uuid-arena-gruesa/valuation
Content-Type: application/json

{
  "averageCost": 45.00
}
```

#### Respuestas
**200 OK - Valoracion de stock actualizada:**
```json
{
  "id": "stock-uuid-arena",
  "warehouseId": "44444444-4444-4444-4444-444444444444",
  "itemId": "item-uuid-arena-gruesa",
  "physicalQty": "18.5000",
  "reservedQty": "0.0000",
  "loanedQty": "0.0000",
  "averageCost": "45.0000",
  "createdAt": "2026-11-09T22:30:00.000Z",
  "updatedAt": "2026-11-09T22:45:00.000Z"
}
```

**400 Bad Request - Costo invalido:**
```json
{
  "statusCode": 400,
  "message": [
    "El costo promedio no puede ser negativo",
    "El costo promedio debe ser un valor numerico"
  ],
  "error": "Bad Request"
}
```

**404 Not Found - Almacen o item no encontrado:**
```json
{
  "statusCode": 404,
  "message": "Almacen no encontrado",
  "error": "Not Found"
}
```
