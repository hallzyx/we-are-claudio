// Requiere la sala local encendida (npm run dev) con los tokens de .dev.vars.example.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const CLI = resolve("scripts/claudio.mjs");
const URL_SALA = process.env.CLAUDIO_TEST_URL ?? "http://127.0.0.1:8787";

function repo(modo = "bloquear", sala = `prueba-${process.pid}-${Math.random()}`) {
  const raiz = mkdtempSync(join(tmpdir(), "claudio-"));
  mkdirSync(join(raiz, "src"));
  writeFileSync(join(raiz, ".claudio-bridge.json"), "\uFEFF" + JSON.stringify({ sala, modo }));
  return raiz;
}

function correr(quien, raiz, args, entrada, url = URL_SALA) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: raiz,
    input: entrada ? JSON.stringify(entrada) : "",
    encoding: "utf8",
    env: {
      ...process.env,
      CLAUDIO_CONFIG: join(raiz, "no-existe.json"),
      CLAUDIO_URL: url,
      CLAUDIO_TOKEN: `token-de-prueba-${quien}`,
    },
  });
  return { codigo: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}

const editar = (quien, raiz, archivo, url) =>
  correr(quien, raiz, ["hook", "pre"], { cwd: raiz, tool_input: { file_path: join(raiz, archivo) } }, url);

test("editar reserva en silencio y bloquea al otro", () => {
  const raiz = repo();
  assert.equal(editar("ana", raiz, "src/auth.ts").out, "");
  assert.equal(editar("ana", raiz, "src/auth.ts").out, "");
  const { hookSpecificOutput } = JSON.parse(editar("luis", raiz, "src/AUTH.ts").out);
  assert.equal(hookSpecificOutput.permissionDecision, "deny");
  assert.match(hookSpecificOutput.permissionDecisionReason, /ana tiene reservado src\/auth\.ts/);
  assert.equal(editar("luis", raiz, "src/otro.ts").out, "");
});

test("modo avisar no bloquea", () => {
  const raiz = repo("avisar");
  editar("ana", raiz, "src/a.ts");
  const { hookSpecificOutput } = JSON.parse(editar("luis", raiz, "src/a.ts").out);
  assert.equal(hookSpecificOutput.permissionDecision, undefined);
  assert.match(hookSpecificOutput.additionalContext, /ana/);
});

test("reservar una carpeta cubre su contenido y liberar la suelta", () => {
  const raiz = repo();
  assert.equal(correr("ana", raiz, ["reservar", "login", "src/"]).out, "Reservado.");
  assert.equal(correr("luis", raiz, ["reservar", "x", "src/a.ts"]).codigo, 2);
  assert.notEqual(editar("luis", raiz, "src/a.ts").out, "");
  assert.match(correr("ana", raiz, ["liberar"]).out, /Liberado: src/);
  assert.equal(editar("luis", raiz, "src/a.ts").out, "");
});

test("mensajes: se avisan una vez leídos no vuelven, y el emisor no los ve", () => {
  const raiz = repo();
  const inicio = { cwd: raiz };
  assert.equal(correr("luis", raiz, ["hook", "prompt"], inicio).out, "");
  assert.match(correr("ana", raiz, ["enviar", "¿tocas", "el login?"]).out, /Enviado/);
  assert.equal(correr("ana", raiz, ["hook", "prompt"], inicio).out, "");
  assert.match(correr("luis", raiz, ["hook", "prompt"], inicio).out, /1 mensaje/);
  assert.match(correr("luis", raiz, ["leer"]).out, /ana: ¿tocas el login\?/);
  assert.equal(correr("luis", raiz, ["leer"]).out, "Sin mensajes nuevos.");
});

test("rechaza token malo, textos largos y rutas fuera del repo", () => {
  const raiz = repo();
  assert.match(correr("nadie", raiz, ["estado"]).err, /token no válido/);
  assert.match(correr("ana", raiz, ["enviar", "x".repeat(1001)]).err, /supera 1000/);
  assert.match(correr("ana", raiz, ["reservar", "t", "../fuera"]).err, /fuera del repo/);
});

test("sin marca o con la sala caída, los hooks callan y no bloquean", () => {
  const sinMarca = mkdtempSync(join(tmpdir(), "claudio-sin-"));
  assert.equal(editar("ana", sinMarca, "a.ts").out, "");
  const caida = editar("ana", repo(), "src/a.ts", "http://127.0.0.1:1");
  assert.deepEqual([caida.codigo, caida.out, caida.err], [0, "", ""]);
});
