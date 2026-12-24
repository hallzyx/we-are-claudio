---
name: instalar
description: Instalar o activar We Are Claudio Bridge, crear la sala en Cloudflare o unirse con una invitación. Úsalo cuando el usuario quiera configurar el puente o falten credenciales.
---

Los tokens son secretos: no los pidas, no los leas ni los muestres, y no abras los archivos de credenciales o invitación. El usuario ejecuta el instalador en su propia terminal.

1. Comprueba `node --version` (18 o superior).
2. Pregunta: "¿Vas a **crear** la sala (necesitas cuenta de Cloudflare, el plan gratis sirve) o a **unirte** a la de tu compa (no la necesitas)?"
3. Dale el comando para que lo ejecute en su terminal, con la ruta completa ya resuelta:
   - crear: `node "${CLAUDE_PLUGIN_ROOT}/scripts/configurar.mjs" crear <su-nombre> <nombre-del-compa>`
   - unirse: `node "${CLAUDE_PLUGIN_ROOT}/scripts/configurar.mjs" unirse "<ruta-de-la-invitación>"`
4. Para activarlo en el proyecto compartido: si no existe `.claudio-bridge.json` en la raíz, ofrece crearlo con `claudio iniciar <nombre-del-proyecto>`. Ambos deben usar el mismo archivo, subido a Git. No hagas commit ni push sin permiso.
5. Recuerda abrir una sesión nueva para que carguen los hooks.
