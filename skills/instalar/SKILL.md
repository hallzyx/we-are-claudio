---
name: instalar
description: Conectar a dos personas con We Are Claudio Bridge. Úsalo cuando el usuario diga "conéctame con mi compa", pegue un código de invitación, o falten credenciales.
---

Haz tú todo lo que puedas. Habla sin jerga y pide una sola cosa por turno.

El programa es `node "${CLAUDE_PLUGIN_ROOT}/scripts/claudio.mjs"` (úsalo si `claudio` aún no está disponible).

**Si el usuario tiene un código** (`https://...#...`): ejecuta `unirse "<código>"` y después `escuchar` en segundo plano. Listo.

**Si no tiene código**, pregunta: "¿Tu compa ya creó la conexión?"
- Sí: que le pida un mensaje de invitación y lo pegue aquí.
- No: hay que crearla, y hace falta una cuenta gratis de Cloudflare. Ejecuta `node "${CLAUDE_PLUGIN_ROOT}/scripts/configurar.mjs" crear <su-nombre> <nombre-del-compa>` (usa los nombres que ya conozcas). La única acción del usuario es autorizar en el navegador. Si el instalador pide elegir cuenta, pregúntale cuál y repite con la variable `CLOUDFLARE_ACCOUNT_ID`. Después ejecuta `invitar` y `escuchar`.

**Después de conectar**, pregunta: "¿En qué organización de GitHub están los repos que comparten?" y ejecuta `compartir <organización>`. Ahí las sesiones se anuncian y escuchan solas; en el resto no.

El instalador no muestra los tokens; no abras los archivos de credenciales ni de invitación. Si dice que la sala ya tiene tokens, no los reemplaces sin permiso.
