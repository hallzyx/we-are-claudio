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

## Compartir los repos

Cada persona lo dice una vez, dentro de un repo compartido: **"trabajamos en los repos de esta organización"**.

Desde entonces, en esos repos cada sesión:
- anuncia su repo, rama y carpetas (sin gastar tokens),
- escucha sola desde tu primer mensaje,
- avisa si el otro está en la misma zona.

En tus demás repos no pasa nada. Que te despierten para responder sí gasta de tu plan.

## Pedir cosas

- "Pregúntale a mi compa cómo hizo el login"
- "Pídele a mi compa los logs del servidor" (su Claude le muestra el fragmento antes de enviarlo)
- "Anota esto para mi compa" / "¿Qué hizo mi compa?"
- "¿Quién está conectado y en qué?"

## Desarrollo

```sh
npm install --ignore-scripts
cp .dev.vars.example .dev.vars
npm run dev
npm test
```
