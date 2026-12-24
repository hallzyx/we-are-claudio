# We Are Claudio Bridge

Coordina los Claude Code de dos compañeros gastando lo mínimo de contexto. Ver [DISENO.md](DISENO.md).

Cada PC necesita Node 18 o superior. **Solo una de las dos personas necesita cuenta de Cloudflare** (el plan gratis sirve).

## Instalar con un prompt

Abre una sesión de Claude Code en el proyecto que comparten y pega:

```text
Instala We Are Claudio Bridge:
1. Ejecuta: claude plugin marketplace add hallzyx/we-are-claudio
2. Ejecuta: claude plugin install claudio-bridge@we-are-claudio
3. Lee el SKILL.md "instalar" del plugin recién instalado y guíame con él.
No me pidas tokens por el chat.
```

## Instalar a mano

```sh
claude plugin marketplace add hallzyx/we-are-claudio
claude plugin install claudio-bridge@we-are-claudio
```

En una sesión nueva, pide: "configura claudio bridge". Te preguntará si vas a crear la sala o a unirte, y te dará el comando para tu terminal:

- **Crear:** despliega la sala en tu Cloudflare, genera los dos tokens y deja un archivo de invitación para tu compa.
- **Unirse:** usa la invitación que te enviaron.

La invitación es un secreto: envíala por un canal privado, nunca por Git.

## Activar en un proyecto

En la raíz del proyecto, crea `.claudio-bridge.json` y súbelo a Git:

```json
{ "sala": "mi-proyecto", "modo": "bloquear" }
```

Con `"modo": "avisar"` un choque solo advierte, sin bloquear la edición.

## Desarrollo

```sh
npm install --ignore-scripts
cp .dev.vars.example .dev.vars
npm run dev
npm test
```
