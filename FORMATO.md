# Formato de datos compartido (versión 2)

Contrato único entre la app del teléfono (JavaScript) y el plugin del escritorio (Python).
Ambos lados DEBEN implementar exactamente estas reglas. Archivo remoto: `habitos.json` en la raíz
del repo privado de datos (rama por defecto), JSON UTF-8.

```json
{
  "version": 2,
  "habits": {
    "<habitId>": {
      "name": "Entrenar 10 min",
      "time": "19:00",            // "" = sin hora. Formato HH:MM 24 h.
      "days": [1,2,3,4,5,6,7],    // 1 = lunes ... 7 = domingo (ISO)
      "created": "2026-12-18",    // fecha local del dispositivo que lo creó
      "updatedAt": 1766080000000, // epoch ms de la última edición (o borrado)
      "deleted": false            // lápida: nunca se quita la clave del mapa
    }
  },
  "marks":   { "<markId>": { "habit": "<habitId>", "date": "YYYY-MM-DD", "t": 1766080000000 } },
  "removed": { "<markId>": 1766080500000 }
}
```

## Identificadores
- `habitId` y `markId`: 12 caracteres hex aleatorios (6 bytes). Únicos; nunca se reutilizan.

## Semántica
- **Fecha**: siempre la fecha LOCAL del dispositivo en el momento de la acción, `YYYY-MM-DD`.
- **Hecho**: el hábito H está hecho el día D si existe algún `markId` en `marks` con `habit=H`, `date=D`
  y `markId` NO está en `removed`.
- **Marcar**: crear un `markId` nuevo en `marks` (si ya está hecho, no hacer nada).
- **Desmarcar**: añadir a `removed` TODOS los `markId` vivos con ese `habit` y `date`.
- **Editar/borrar hábito**: cambiar campos y poner `updatedAt = ahora`. Borrar = `deleted: true`.
- Un hábito con `deleted: true` no se muestra ni avisa. Sus marcas se conservan.
- **Programado**: el hábito toca el día D si `isoWeekday(D) ∈ days` y `D >= created`.
- **Racha**: desde hoy hacia atrás, contar días programados hechos consecutivos; hoy sin marcar no
  rompe la racha (se salta); el primer día programado pasado sin hacer la corta. Días no programados
  se saltan. Máximo 400 días hacia atrás.
- **Últimos 7 días**: para cada día: `"off"` si no programado, `"done"` si hecho, si no `"missed"`.

## Fusión (merge) — determinista, conmutativa, idempotente
`merge(a, b)`:
- `marks` = unión por clave (si una clave está en ambos, quedarse con la de `a`; son inmutables).
- `removed` = unión por clave; valor = máximo.
- `habits` = por clave, gana el de mayor `updatedAt`; empate → gana el que tenga `deleted: true`;
  empate otra vez → gana el de JSON canónico lexicográficamente mayor.
- `version` = 2.

## Canonicalización (para comparar y para escribir)
JSON con claves ordenadas alfabéticamente en todos los niveles, separadores `,` y `:` SIN espacios,
`ensure_ascii` falso (UTF-8 directo), sin salto de línea final. Dos documentos son iguales si su
forma canónica es igual. El archivo remoto se escribe en forma canónica.

## Sincronización (ambos lados)
1. GET `repos/{owner}/{repo}/contents/habitos.json`. 404 → remoto = vacío, sin `sha` (si además el repo
   responde 404, es falta de acceso, no un remoto vacío).
   Si el remoto no parsea, está vacío, tiene forma inválida (raíz que no es objeto, `habits` ausente, o
   `habits`/`marks`/`removed` que no son objetos) o su `version` numérica es > 2 → NO escribir (sin PUT),
   no tocar el local y mostrar el error. Si la respuesta trae `content` vacío con `size` > 0 (o
   `encoding` = `"none"`), el archivo supera 1 MB y la API no lo entrega: tampoco se escribe (ver Capacidad).
   Un `content` vacío con `size` 0 es un archivo de 0 bytes, es decir, un remoto vacío/dañado.
2. `m = merge(local, remoto)`.
3. Si `canon(m) != canon(remoto)` → PUT con `content` = base64(UTF-8(canon(m))), `sha` (si había),
   `message` = `"sync: <dispositivo>"`. Solo se escribe si hubo cambios.
4. Si el PUT responde 409 o 422 (sha viejo): esperar 1 s, 2 s, 4 s y repetir desde 1; máximo 3 reintentos.
5. Guardar `m` como local. Registrar `lastSyncOk` (epoch ms) o el error.
6. 401/403 → error "token inválido o caducado", visible para el usuario.

## Capacidad
La Contents API entrega el contenido en base64 solo hasta 1 MB. En la forma canónica compacta (la que se
escribe) cada marca ocupa unos 78 bytes (medido), es decir ~13.000 marcas. Con 1 hábito diario son ~35 años;
con 10 hábitos diarios, ~3,5 años. Cuando se acerque al límite, el plan para v3 es repartir por años
(sharding anual) o compactar marcas antiguas (ver `ROADMAP.md`).

## Documento vacío
`{"version":2,"habits":{},"marks":{},"removed":{}}`

## Migración desde v1 (solo escritorio)
v1 = `{"habits":[{id,name,time,days,created?}], "log":{"YYYY-MM-DD":[ids]}}`.
Antes de migrar copiar a `habitos.json.v1.bak` (nunca se borra). Cada hábito → `updatedAt = ahora`,
`deleted:false`, `created` (o hoy). Cada `log[D]` con id → un mark nuevo `{habit:id, date:D, t:ahora}`.

## Vectores de prueba
Prueba cruzada: `node test/cruzado.mjs` genera documentos al azar y compara `canon(merge)`, hecho/racha y
7 días entre `core.js` (app) y el script Python del escritorio (`habitos core-check`, que lee JSON por stdin).
