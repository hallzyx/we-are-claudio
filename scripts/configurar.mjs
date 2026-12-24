#!/usr/bin/env node
// Instalador de We Are Claudio Bridge. Lo ejecuta la persona en su terminal:
// los tokens nunca se imprimen ni pasan por el chat.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const CREDENCIALES = join(homedir(), ".claudio-bridge-credenciales.json");
const WRANGLER = process.env.CLAUDIO_WRANGLER ?? "npx --yes wrangler@4";
const CONFIG = `--config "${join(RAIZ, "wrangler.jsonc")}"`;

const AYUDA = `configurar.mjs crear <tu-nombre> <nombre-de-tu-compa>   (necesita cuenta de Cloudflare)
configurar.mjs unirse <archivo-de-invitación>             (no necesita Cloudflare)`;

async function preguntar(texto) {
  if (!process.stdin.isTTY) return "";
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const respuesta = await rl.question(texto);
  rl.close();
  return respuesta.trim();
}

function wrangler(args, opciones = {}) {
  return spawnSync(`${WRANGLER} ${args}`, {
    shell: true,
    encoding: "utf8",
    env: { ...process.env, npm_config_ignore_scripts: "true" },
    ...opciones,
  });
}

function exigir(resultado, paso) {
  if (resultado.status !== 0) {
    throw new Error(`falló "${paso}"\n${resultado.stderr ?? ""}${resultado.stdout ?? ""}`);
  }
  return resultado.stdout ?? "";
}

const cuentasDe = (salida) =>
  [...salida.matchAll(/[│|]\s*([^│|\n]+?)\s*[│|]\s*([0-9a-f]{32})\s*[│|]/g)].map(([, nombre, id]) => ({ nombre, id }));

async function elegirCuenta() {
  let salida = wrangler("whoami").stdout ?? "";
  if (!cuentasDe(salida).length) {
    console.log("Inicia sesión en Cloudflare (se abrirá el navegador)...");
    exigir(wrangler("login", { stdio: "inherit" }), "wrangler login");
    salida = exigir(wrangler("whoami"), "wrangler whoami");
  }
  if (process.env.CLOUDFLARE_ACCOUNT_ID) return;
  const cuentas = cuentasDe(salida);
  if (cuentas.length < 2) return;
  console.log(cuentas.map((c, i) => `  ${i + 1}. ${c.nombre}`).join("\n"));
  if (!process.stdin.isTTY) {
    throw new Error(`hay varias cuentas; repite con CLOUDFLARE_ACCOUNT_ID:\n${cuentas.map((c) => `  ${c.id}  ${c.nombre}`).join("\n")}`);
  }
  const elegida = cuentas[Number(await preguntar("¿En qué cuenta creo la sala? (número): ")) - 1];
  if (!elegida) throw new Error("opción no válida");
  process.env.CLOUDFLARE_ACCOUNT_ID = elegida.id;
}

function guardar(archivo, datos) {
  writeFileSync(archivo, JSON.stringify(datos, null, 2) + "\n", { mode: 0o600 });
}

async function probar({ url, token }) {
  for (let intento = 0; intento < 5; intento++) {
    try {
      const r = await fetch(`${url}/v1/estado`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify({ repo: "prueba" }),
        signal: AbortSignal.timeout(5000),
      });
      if (r.ok) return console.log("Conexión con la sala: correcta.");
    } catch {}
    await new Promise((listo) => setTimeout(listo, 2000));
  }
  console.log("La sala todavía no responde. Puede tardar un par de minutos; prueba luego con: claudio estado");
}

async function crear(yo, compa) {
  const valido = /^[a-z0-9_-]{1,30}$/i;
  if (!valido.test(yo ?? "") || !valido.test(compa ?? "") || yo === compa) {
    throw new Error("indica dos nombres distintos, sin espacios: crear ana luis");
  }
  await elegirCuenta();

  console.log("Desplegando la sala...");
  const salida = exigir(wrangler(`deploy ${CONFIG}`), "wrangler deploy");
  const url = salida.match(/https:\/\/[^\s]+\.workers\.dev/)?.[0];
  if (!url) throw new Error(`no encontré la URL de la sala en la salida:\n${salida}`);

  if (exigir(wrangler(`secret list ${CONFIG}`), "wrangler secret list").includes('"TOKENS"')) {
    const r = await preguntar("La sala ya tiene tokens. Si los reemplazo, los anteriores dejan de servir. ¿Sigo? (s/N): ");
    if (r.toLowerCase() !== "s") return console.log("No cambié nada.");
  }

  const mio = randomBytes(32).toString("hex");
  const suyo = randomBytes(32).toString("hex");
  exigir(wrangler(`secret put TOKENS ${CONFIG}`, { input: `${yo}:${mio},${compa}:${suyo}\n` }), "wrangler secret put");

  guardar(CREDENCIALES, { url, token: mio });
  const invitacion = join(homedir(), `claudio-invitacion-${compa}.json`);
  guardar(invitacion, { url, token: suyo });

  console.log(`\nSala lista: ${url}`);
  console.log(`Tus credenciales: ${CREDENCIALES}`);
  console.log(`Invitación para ${compa}: ${invitacion}`);
  console.log("Envíasela por un canal privado (nunca por Git) y bórrala después.");
  await probar({ url, token: mio });
}

async function unirse(archivo) {
  if (!archivo || !existsSync(resolve(archivo))) throw new Error("indica el archivo de invitación que te enviaron");
  const { url, token } = JSON.parse(readFileSync(resolve(archivo), "utf8").replace(/^\uFEFF/, ""));
  if (!/^https:\/\//.test(url ?? "") || typeof token !== "string" || !token) {
    throw new Error("el archivo no es una invitación válida");
  }
  if (existsSync(CREDENCIALES)) {
    const r = await preguntar("Ya tienes credenciales guardadas. ¿Las reemplazo? (s/N): ");
    if (r.toLowerCase() !== "s") return console.log("No cambié nada.");
  }
  console.log(`Sala: ${url}`);
  guardar(CREDENCIALES, { url, token });
  console.log(`Credenciales guardadas en ${CREDENCIALES}. Ya puedes borrar la invitación.`);
  await probar({ url, token });
}

const [accion, ...args] = process.argv.slice(2);
try {
  if (accion === "crear") await crear(...args);
  else if (accion === "unirse") await unirse(...args);
  else console.log(AYUDA);
} catch (e) {
  console.error(`claudio: ${e.message}`);
  process.exitCode = 1;
}
