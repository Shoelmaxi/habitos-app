# Formato de pendientes compartido (versión 2)

Contrato único entre la app Hábitos (JavaScript) y el plugin `pendientes` del escritorio (Python).
Ambos lados DEBEN implementar exactamente estas reglas. Archivo remoto: `pendientes.json` en la raíz del
repo privado de datos, JSON UTF-8. (La versión 1 es el `tasks.json` local antiguo del plugin.)

```json
{
  "version": 2,
  "tasks": {
    "<taskId>": {
      "text": "Llamar al dentista",
      "due": "2026-12-24",         // "" = sin fecha. Fecha local AAAA-MM-DD
      "prio": "media",             // "alta" | "media" | "baja"
      "tag": "",                   // sin "#"; "" = sin etiqueta
      "createdAt": 1797880000000,  // epoch ms
      "updatedAt": 1797880000000,  // última edición de text/due/prio/tag
      "done": false,
      "doneAt": 0                  // epoch ms del último cambio de `done` (marcar O desmarcar); 0 = nunca cambió
    },
    "<taskId>": { "deleted": true, "deletedAt": 1797880500000 }   // lápida: nunca se quita la clave
  }
}
```

- `taskId`: 12 caracteres hex minúsculos aleatorios. Nunca se reutilizan.
- Una tarea viva tiene exactamente esos 8 campos; una lápida, exactamente esos 2. Campos extra se descartan.
- `text`: sin espacios en los extremos, saltos de línea convertidos en un espacio, no vacío, máximo 500 puntos de código.
  `tag`: igual, puede ser vacía, máximo 40.
- **Espacio** es exactamente U+0020, U+0009, U+000A y U+000D: recortar quita solo esos (no usar `trim()` ni `strip()` a secas).
  Salto de línea = `\r\n`, `\n` o `\r`. Las longitudes se cuentan en puntos de código.

## Acciones
Relojes: el sello nuevo es `max(ahora, sello anterior del mismo grupo + 1)`, para que un reloj atrasado nunca
haga perder una acción hecha después de ver la versión anterior.
- **Agregar**: `createdAt = updatedAt = ahora`, `done:false`, `doneAt:0`.
- **Editar**: cambia text/due/prio/tag y sella `updatedAt`. Si nada cambió, no se sella ni se escribe.
- **Marcar / desmarcar**: cambia `done` y sella `doneAt`. Si ya estaba así, no hace nada.
- **Borrar** (también "borrar hechas" y el archivado `gc`): reemplaza la tarea por su lápida. Es definitivo.
- `gc` (manual) archiva las que tienen `done:true` y `doneAt` de hace más de N días. Con repositorio configurado sincroniza antes, y si
  esa sincronización falla no archiva nada: así no borra una tarea que se desmarcó en el otro lado.

## Validación
Orden (el primer error manda; en core-check, `a` completo y luego `b`): JSON estricto, raíz objeto, `version`, `tasks`, entradas.
Se aplica al remoto antes de fusionar y al local al leerlo. Es inválido (error, NO se escribe nada): raíz que no es
objeto; `version` distinta de 2 (numérica mayor que 2 → error `version`, "actualiza la app/el plugin"; cualquier otra → `remote`); `tasks` ausente o que no es objeto;
una clave que no calza completa con `[0-9a-f]{12}` (Python: `fullmatch`); una entrada que no es objeto; una lápida (`deleted === true`) sin `deletedAt` válido; una
viva a la que le falta un campo, con tipo incorrecto, `text` vacío tras recortar, `prio` desconocida o `due` que no es "" ni una
fecha real del calendario. Sello válido: número de valor entero entre 0 y 2^53−1 (`1.0` y `1e3` cuentan; un booleano no es número).
Fecha válida: `[0-9]{4}-[0-9]{2}-[0-9]{2}` completa, año 0001–9999, con día y mes reales comprobados por aritmética (no fiarse de
`new Date`, que desborda, ni de `fromisoformat`, que acepta otras formas). JSON estricto: `NaN` e `Infinity` son inválidos
(Python: `parse_constant`). Un string con un sustituto suelto (U+D800–DFFF) es inválido, y al agregar o editar se rechaza.
`deleted === true` es estricto (Python: `is True`).
`deleted` presente y distinto de `true` → se ignora como campo extra. Un `text` o `tag` más largo que el máximo se acepta al leer (no se recorta).
Al leer no se modifica el texto; la limpieza se hace al agregar o editar.

## Fusión — determinista, conmutativa, asociativa, idempotente
`merge(a, b)`, por cada clave de la unión:
- Solo en un lado → esa.
- Alguna es lápida → lápida; `deletedAt` = máximo de los que existan. **Borrar siempre gana**, aunque el otro lado editara después.
- Ambas vivas → tres grupos independientes:
  1. contenido `{text, due, prio, tag, updatedAt}`: gana el mayor `updatedAt`; empate → el de mayor
     `canon([text, due, prio, tag])`, comparado por **puntos de código** (en JS no usar `<` entre strings: compara unidades UTF-16).
  2. estado `{done, doneAt}`: gana el mayor `doneAt`; empate → el que tenga `done:true`.
  3. `createdAt`: el mínimo.

Consecuencias: agregar en ambos lados deja las dos; editar el texto en uno y marcar en el otro conserva ambos cambios;
editar lo mismo en ambos conserva la edición más reciente (un grupo entero, sin mezclar text de uno con due del otro).

## Forma canónica
La misma de `FORMATO.md`: claves ordenadas, separadores `,` y `:` sin espacios, UTF-8 directo, sin salto final. Los sellos se
escriben como enteros. El remoto se escribe en forma canónica.

## Sincronización
La misma de `FORMATO.md` (pasos 1 a 6) con `pendientes.json`: 404 del archivo con el repo visible → vacío sin `sha`; remoto dañado,
de versión nueva o > 1 MB → no escribir ni tocar el local; PUT solo si cambió; 409/422 → 1 s, 2 s, 4 s y repetir desde el GET.
Al guardar en local se vuelve a fusionar con lo que haya en ese momento (pudo cambiar durante la red). El estado de sync de pendientes
(último éxito, error) es independiente del de hábitos: el fallo de uno no frena al otro.

## Vistas (iguales en ambos lados)
Con `hoy` = fecha local y `finSemana` = el domingo de esta semana (si hoy es domingo, hoy). Pendientes (`done:false`):
Vencidas `due < hoy` · Hoy `due = hoy` · Esta semana `hoy < due <= finSemana` · Próximas `due > finSemana` · Sin fecha `due = ""`.
Orden: `due` (vacía al final), prioridad alta→baja, `createdAt`, id. Hechas: por `doneAt` descendente, luego id.

## Local antiguo (solo escritorio)
Un `tasks.json` v1 (`{"version":1,"items":[…]}`) se migra una sola vez, bajo el bloqueo: copia a `tasks.json.v1.bak` (nunca se pisa), ids
nuevos de 12 hex, `createdAt = updatedAt` = el de v1 (hora local) o ahora, `doneAt` = el de v1 o `updatedAt` si está hecha, 0 si no.
Si algo falla no se toca nada. Un local inválido nunca se trata como vacío: error visible.

## Capacidad
Si el resultado a escribir supera 1.000.000 de bytes: error visible y no se escribe el remoto.
Una viva ocupa unos 200 bytes y una lápida unos 60: 1 MB da para años de uso normal. Las lápidas no se purgan en esta versión.

## Documento vacío
`{"tasks":{},"version":2}`

## Prueba cruzada
`tasks core-check` lee `{"a":doc,"b":doc,"today":"AAAA-MM-DD"}` por stdin e imprime en una línea
`{"merged_canon": "<canon>", "views": {"vencidas":[ids],"hoy":[ids],"semana":[ids],"proximas":[ids],"sinfecha":[ids],"hechas":[ids]}}`,
o `{"error":"remote"}` / `{"error":"version"}` si `a` o `b` no valida. `test/cruzado-pendientes.mjs` lo compara con el lado JS.
