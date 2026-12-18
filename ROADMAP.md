# Hoja de ruta

## Fase 2 — antes de ponerle hora al aviso
- Flush al ocultar la app: hoy es best-effort (usa `keepalive` en el GET y en el PUT si cabe en 64 KB). Si no llega a subir, los datos quedan a salvo en local y suben al reabrir. Mejora futura: PUT directo con el `sha` cacheado, sin GET previo.
- Pull fresco antes de notificar (no avisar con datos viejos).
- Deduplicación persistida en disco (no repetir avisos tras reiniciar).
- Aviso único cuando pasen más de 24 h sin sincronizar.
- Rotar el topic de ntfy.

## Fase 2 — otras
- ETag / `If-None-Match` para ahorrar cuota y datos.
- Sincronizar al reanudar en el PC.
- Botón de sync manual en el popup.
- `habitos doctor` (diagnóstico del plugin).
- Banner de service worker en espera, versión visible y limpiar caché sin borrar token ni cola.
- Versionado automático de la caché del service worker.
- Log de diagnóstico.
- Marcar los últimos 7 días, toast para deshacer y vibración.
- Shortcuts del manifest.
- IndexedDB en lugar de `localStorage`.
- `install.sh` para el plugin.
- Remoto privado del plugin.
- Cron de GitHub Actions que envíe a ntfy, considerando desfase de cron, UTC y horario de verano de Chile.
- Acciones de 1 toque y snooze en la notificación.
- Importar/exportar configuración.
- Aviso de caducidad del token: GitHub no expone `github-authentication-token-expiration` por CORS; alternativa a evaluar: fecha de vencimiento ingresada a mano.

## CI
No aplica aún: `test/cruzado.mjs` necesita el plugin local, así que una CI solo correría `test/core.test.mjs`.

## Plan para el límite de 1 MB (eventual v3)
- Sharding anual (`habitos-2026.json`, ...) o compactación de marcas de más de 90 días.
- `day_cutoff_hour` (el día cambia a una hora configurable).
Ver "Capacidad" en `FORMATO.md`.

## Fase 3
- Consistencia a 30 días.
- Saltar un día con justificación (skip).
- Frecuencia flexible.
- Estado mínimo ("al menos hice algo").
- Cue (disparador) por hábito.
- Nota de hasta 140 caracteres.
- Mapa de calor monocromo.
- Orden y grupos.
- Exportar CSV/JSON.
- Archivo de hábitos retirados.

## Fuera de alcance, siempre
To-do, Pomodoro, gamificación, IA embebida, app nativa.

## Checklist de permisos mínimos del PAT
- Fine-grained token.
- Repository access: solo el repo de datos (Shoelmaxi/habitos-datos).
- Contents: Read and write; Metadata: read; nada más.
- Vencimiento: 1 año.

## Riesgo conocido
El token vive en `localStorage`, que comparte origen con otros proyectos de GitHub Pages de la misma cuenta.
