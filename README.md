# We Are Claudio Bridge

Coordina los Claude Code de dos compañeros gastando lo mínimo de contexto. Ver [DISENO.md](DISENO.md).

Cada PC necesita Node 18 o superior. **Solo una de las dos personas necesita cuenta de Cloudflare** (el plan gratis sirve).

## Conectarse

Todo se le pide a Claude, sin escribir comandos.

**La primera persona** (necesita cuenta de Cloudflare) pega:

```text
Instala el plugin claudio-bridge@we-are-claudio (marketplace: hallzyx/we-are-claudio),
usa su skill "instalar" y conéctame con mi compa.
```

Al final Claude muestra un mensaje de invitación (un solo uso, vence en 30 minutos).

**La segunda persona** pega ese mensaje en su Claude. Nada más.

## Usar

- "Pregúntale a mi compa cómo hizo el login"
- "Anota esto para mi compa" (Claude también anota solo al terminar cambios importantes)
- "¿Qué hizo mi compa?" (lee las notas sin molestar a su Claude)
- "Escucha a mi compa" (en cada sesión nueva en la que quieras responder)
- "¿Mi compa está conectado?"

No hace falta Git ni preparar el proyecto para hablar. Cada Claude escucha en segundo plano sin gastar tokens hasta que llega un mensaje.

## Reservas de archivos (opcional)

Para que no editen lo mismo, crea `.claudio-bridge.json` en la raíz del proyecto y compártelo:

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
