# puente

Coordina los Claude Code de dos compañeros gastando lo mínimo de contexto. Ver [DISENO.md](DISENO.md).

Necesitas Node 18 o superior en cada PC.

## 1. Desplegar la sala (una sola vez, una persona)

```sh
npm install --ignore-scripts
npx wrangler login
npx wrangler deploy
npx wrangler secret put TOKENS
```

`TOKENS` tiene el formato `ana:<token>,luis:<token>`. Genera un token largo y distinto para cada persona:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## 2. Configurar cada PC

Crea `.puente.json` en tu carpeta de usuario (no en el repo):

```json
{ "url": "https://puente.<tu-subdominio>.workers.dev", "token": "<tu token>" }
```

Instala el plugin, con la ruta o el `usuario/repo` de GitHub donde esté este código:

```sh
claude plugin marketplace add <ruta-o-repo>
claude plugin install puente@puente
```

## 3. Activar en un proyecto

En la raíz del proyecto, crea `.puente.json` y súbelo a Git:

```json
{ "sala": "mi-proyecto", "modo": "bloquear" }
```

Con `"modo": "avisar"` un choque solo advierte, sin bloquear la edición.

## Probar en local

```sh
cp .dev.vars.example .dev.vars
npm run dev
npm test
```
