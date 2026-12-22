# Hábitos

App web instalable (PWA) para llevar hábitos diarios desde Android. Funciona sin conexión y
sincroniza con el escritorio a través de un archivo `habitos.json` en un repositorio privado de
GitHub. El formato de datos está en [`FORMATO.md`](FORMATO.md).

No lleva ningún repositorio, usuario ni token escrito en el código: se piden la primera vez y se
guardan solo en el teléfono (`localStorage`).

## Marcar

Cada hábito muestra los últimos 7 días: toca cualquiera para marcarlo o desmarcarlo. Abrir la app con
`?marcar=<id>&dia=AAAA-MM-DD` (el enlace de la notificación) lo deja marcado ese día, con opción de deshacer.

## Pendientes

La pestaña **Pendientes** es una lista de tareas con fecha y prioridad (grupos Vencidas, Hoy, Esta semana, Próximas
y Sin fecha, y las Hechas plegadas abajo). Usa el mismo repositorio y token que los hábitos pero su propio archivo,
`pendientes.json`, con su propia copia local y su propio estado de sincronización: si uno falla, el otro sigue. El
formato y las reglas de fusión están en [`FORMATO-pendientes.md`](FORMATO-pendientes.md); una copia local dañada
nunca se pisa ni se toma por vacía.

## Instalar en Android

1. Abre el enlace de la app (`https://<usuario>.github.io/habitos-app/`) en Chrome.
2. Menú de Chrome (tres puntos) → **Instalar app** o **Agregar a pantalla de inicio**.
3. Abre la app instalada e introduce repositorio y token (ver abajo).

## Crear el token (fine-grained)

1. Entra en <https://github.com/settings/personal-access-tokens/new>.
2. **Repository access**: *Only select repositories* → elige el repositorio privado de datos.
3. **Permissions → Repository → Contents**: *Read and write*.
4. **Expiration**: 1 año.
5. Genera el token, cópialo y pégalo en la app junto con el repositorio (`usuario/nombre`).

Cuando el token caduque o deje de valer, la barra de sincronización se invierte (fondo oscuro, borde grueso)
("⚠ TOKEN CADUCADO — SIN SYNC", con "Tocar para arreglar"). Toca la barra, crea un token nuevo y pégalo.

## Validación del token

Al guardar, la app consulta `GET /repos/{repo}` con el token: 401 = token inválido, 404 = sin acceso a
ese repo, `permissions.push === false` = solo lectura. Nota: en repos propios `permissions.push` puede
reflejar el rol de dueño y no el permiso del token, así que la validación no garantiza detectar un token
de solo lectura. Sin conexión no se guarda nada.

## Sincronización

- Al abrir, al volver a la app, 2 s después de cada cambio y cada 60 s mientras está visible.
- Sin conexión todo queda guardado en el teléfono y se sincroniza al volver la red.
- Cada petición tiene un límite de 15 s. Si el remoto está dañado o es de una versión nueva, no se escribe nada y se muestra el aviso.
- Solo se escribe en GitHub si hay cambios; los conflictos se resuelven con la fusión de `FORMATO.md`.

## Desarrollo

```
node test/core.test.mjs      # pruebas de core.js
node test/pendientes.test.mjs # pruebas de pendientes.js
node test/cruzado-pendientes.mjs # cruzada de pendientes contra el plugin (Python)
node test/cruzado.mjs        # prueba cruzada contra el plugin de escritorio (Python)
python3 -m http.server 8765  # servir en local
```

Al cambiar archivos de la app, sube la versión de `CACHE` en `sw.js` para que los teléfonos
descarguen la actualización.

Publicación: GitHub Pages desde la rama `main` (carpeta raíz). El archivo `.nojekyll` evita el
procesado de Jekyll.
