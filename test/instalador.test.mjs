// Usa un Wrangler falso: no toca Cloudflare.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const SCRIPT = resolve("scripts/configurar.mjs");

function falso(carpeta) {
  const archivo = join(carpeta, "wrangler-falso.mjs");
  writeFileSync(archivo, `
    import { readFileSync, writeFileSync } from "node:fs";
    const [a, b] = process.argv.slice(2);
    if (a === "whoami") console.log("│ Mi cuenta │ 0123456789abcdef0123456789abcdef │");
    if (a === "deploy") console.log("https://claudio-bridge.prueba.workers.dev");
    if (a === "secret" && b === "list") console.log("[]");
    if (a === "secret" && b === "put") writeFileSync(${JSON.stringify(join(carpeta, "secreto.txt"))}, readFileSync(0));
  `);
  return `node "${archivo}"`;
}

function correr(casa, args) {
  // --import simula la red: ninguna prueba sale a internet.
  const sinRed = "data:text/javascript,globalThis.fetch=async()=>({ok:true})";
  return spawnSync(process.execPath, ["--import", sinRed, SCRIPT, ...args], {
    encoding: "utf8",
    env: { ...process.env, HOME: casa, USERPROFILE: casa, CLAUDIO_WRANGLER: falso(casa) },
  });
}

const nueva = () => mkdtempSync(join(tmpdir(), "claudio-casa-"));
const leer = (...p) => readFileSync(join(...p), "utf8");

test("crear deja tokens distintos, invitación y no los imprime; unirse la usa", () => {
  const ana = nueva();
  const r = correr(ana, ["crear", "ana", "luis"]);
  assert.equal(r.status, 0, r.stderr);
  const mia = JSON.parse(leer(ana, ".claudio-bridge-credenciales.json"));
  const suya = JSON.parse(leer(ana, "claudio-invitacion-luis.json"));
  assert.notEqual(mia.token, suya.token);
  assert.equal(leer(ana, "secreto.txt").trim(), `ana:${mia.token},luis:${suya.token}`);
  assert.ok(!r.stdout.includes(mia.token) && !r.stdout.includes(suya.token));

  const luis = nueva();
  const u = correr(luis, ["unirse", join(ana, "claudio-invitacion-luis.json")]);
  assert.equal(u.status, 0, u.stderr);
  assert.deepEqual(JSON.parse(leer(luis, ".claudio-bridge-credenciales.json")), suya);
});

test("rechaza nombres repetidos e invitaciones falsas", () => {
  const casa = nueva();
  assert.equal(correr(casa, ["crear", "ana", "ana"]).status, 1);
  const mala = join(casa, "mala.json");
  writeFileSync(mala, JSON.stringify({ url: "http://inseguro", token: "x" }));
  assert.equal(correr(casa, ["unirse", mala]).status, 1);
});
