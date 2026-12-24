// Requiere la sala local encendida (npm run dev) con los tokens de .dev.vars.example.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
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
  const vecino = JSON.parse(editar("luis", raiz, "src/otro.ts").out).hookSpecificOutput;
  assert.match(vecino.additionalContext, /Misma zona/);
  assert.equal(vecino.permissionDecision, undefined);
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
  for (const quien of ["ana", "luis"]) {
    while (correr(quien, raiz, ["leer"]).out !== "Sin mensajes nuevos.");
  }
  assert.equal(correr("luis", raiz, ["hook", "prompt"], inicio).out, "");
  assert.match(correr("ana", raiz, ["enviar", "¿tocas", "el login?"]).out, /Enviado/);
  assert.equal(correr("ana", raiz, ["hook", "prompt"], inicio).out, "");
  assert.match(correr("luis", raiz, ["hook", "prompt"], inicio).out, /1 mensaje/);
  assert.match(correr("luis", raiz, ["leer"]).out, /ana[^:]*: ¿tocas el login\?/);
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

test("notas: el otro las lee y puede buscar", () => {
  const raiz = repo();
  const marca = `zz${Date.now()}`;
  assert.match(correr("ana", raiz, ["anotar", `El login usa ${marca}`]).out, /guardada/);
  assert.match(correr("luis", raiz, ["notas", marca.toUpperCase()]).out, new RegExp(`ana[^:]*: El login usa ${marca}`));
  assert.equal(correr("luis", raiz, ["notas", "inexistente-xyz"]).out, "No hay notas sobre eso.");
  assert.match(correr("ana", raiz, ["anotar", "x".repeat(501)]).err, /supera 500/);
});

function repoGit(dueno, nombre) {
  const raiz = mkdtempSync(join(tmpdir(), "claudio-git-"));
  for (const args of [["init", "-q"], ["remote", "add", "origin", `https://github.com/${dueno}/${nombre}.git`]]) {
    spawnSync("git", args, { cwd: raiz });
  }
  return raiz;
}

test("repos de la organización: anuncian, avisan si coinciden y dirigen los mensajes", () => {
  const org = `org${Date.now()}`;
  process.env.CLAUDIO_ORGS = org;
  const [ana, luis, landing, personal] = [repoGit(org, "app"), repoGit(org, "app"), repoGit(org, "landing"), repoGit("otro", "cosa")];
  const inicio = (quien, raiz) => correr(quien, raiz, ["hook", "inicio"], { cwd: raiz }).out;
  try {
    assert.match(inicio("ana", ana), new RegExp(`compartido \\(${org}/app\\).*claudio escuchar`));
    assert.equal(inicio("ana", personal), "");
    assert.equal(editar("ana", personal, "a.ts").out, "");

    assert.equal(editar("ana", ana, "src/auth/login.ts").out, "");
    const cerca = JSON.parse(editar("luis", luis, "src/auth/token.ts").out).hookSpecificOutput;
    assert.match(cerca.additionalContext, /Misma zona \(src\/auth\): ana/);
    assert.equal(cerca.permissionDecision, undefined);
    assert.equal(editar("luis", luis, "src/auth/otro.ts").out, "");
    assert.match(editar("luis", luis, "src/auth/login.ts").out, /deny/);
    assert.match(inicio("luis", luis), new RegExp(`ana está en ${org}/app.*src/auth`));

    // Con luis en el mismo repo, la pregunta va a ese repo y no a la sesión de la landing.
    for (const q of ["ana", "luis"]) while (correr(q, personal, ["leer"]).out !== "Sin mensajes nuevos.");
    const marca = `pregunta-${org}`;
    assert.match(correr("ana", ana, ["enviar", marca]).out, /Enviado/);
    const pendiente = (raiz) => correr("luis", raiz, ["hook", "prompt"], { cwd: raiz }).out;
    assert.equal(pendiente(landing), "");
    assert.match(pendiente(luis), /1 mensaje/);
    assert.match(correr("luis", luis, ["leer"]).out, new RegExp(`ana \\[${org}/app\\]: ${marca}`));
  } finally {
    delete process.env.CLAUDIO_ORGS;
  }
});

function enCasa(casa, args, extra = {}) {
  const env = { ...process.env, CLAUDIO_CONFIG: join(casa, "cred.json"), CLAUDIO_INTERVALO: "200", ...extra };
  return spawn(process.execPath, [CLI, ...args], { cwd: casa, env });
}

function salida(proceso) {
  let texto = "";
  proceso.stdout.on("data", (d) => (texto += d));
  proceso.stderr.on("data", (d) => (texto += d));
  return new Promise((listo) => proceso.on("close", (codigo) => listo({ codigo, texto })));
}

test("sin Git: invitar, unirse con el código, preguntar y recibir la respuesta", async () => {
  const [ana, nuevo] = [mkdtempSync(join(tmpdir(), "claudio-a-")), mkdtempSync(join(tmpdir(), "claudio-b-"))];
  const deAna = { CLAUDIO_URL: URL_SALA, CLAUDIO_TOKEN: "token-de-prueba-ana" };

  const invitacion = await salida(enCasa(ana, ["invitar"], deAna));
  const codigo = invitacion.texto.match(/unirse "([^"]+)"/)[1];
  const union = await salida(enCasa(nuevo, ["unirse", codigo, "Sofía"]));
  assert.match(union.texto, /Conectado como sofia/);
  assert.equal((await salida(enCasa(mkdtempSync(join(tmpdir(), "claudio-c-")), ["unirse", codigo]))).codigo, 1);

  // Vacía lo pendiente de pruebas anteriores.
  for (let i = 0; i < 3; i++) {
    await salida(enCasa(ana, ["leer"], deAna));
    await salida(enCasa(nuevo, ["leer"]));
  }

  const escucha = salida(enCasa(nuevo, ["escuchar"]));
  const pregunta = enCasa(ana, ["preguntar", "¿qué puerto usas?"], deAna);
  const respuestaDeAna = salida(pregunta);
  const recibido = await escucha;
  const id = recibido.texto.match(/#(\d+) ana: ¿qué puerto usas\?/)[1];
  await salida(enCasa(nuevo, ["enviar", "el 8787", "--re", id]));
  assert.match((await respuestaDeAna).texto, new RegExp(`responde a #${id}\\) sofia[^:]*: el 8787`));
  assert.match((await salida(enCasa(ana, ["quien"], deAna))).texto, /sofia.*conectado ahora/);
});
