import { DurableObject } from "cloudflare:workers";

interface Env {
  SALA: DurableObjectNamespace<Sala>;
  /** "nombre:token,nombre:token" (secreto) */
  TOKENS: string;
}

const HORA = 60 * 60 * 1000;
const TTL_RESERVA = 2 * HORA;
const TTL_MENSAJE = 24 * HORA;
const MAX_CUERPO = 8_000;
const TTL_INVITACION = HORA / 2;
const TTL_NOTA = 30 * 24 * HORA;

type Reserva = { ruta: string; usuario: string; tarea: string; expira: number };
type Mensaje = { id: number; de: string; texto: string; re: number | null; creado: number };
type Cuerpo = Record<string, unknown>;

class Invalido extends Error {}

function texto(valor: unknown, campo: string, max: number): string {
  if (typeof valor !== "string" || !valor.trim()) throw new Invalido(`falta ${campo}`);
  if (valor.length > max) throw new Invalido(`${campo} supera ${max} caracteres`);
  return valor.trim();
}

/** Ruta relativa al repo, con "/" y sin "./" ni "/" final. */
function ruta(valor: unknown): string {
  const limpia = texto(valor, "ruta", 300)
    .replaceAll("\\", "/")
    .replace(/^(\.\/)+/, "")
    .replace(/\/+$/, "");
  const partes = limpia.split("/");
  if (partes.some((p) => p === "" || p === "." || p === "..")) {
    throw new Invalido(`ruta no válida: ${limpia}`);
  }
  return limpia;
}

/** Una carpeta reservada cubre todo lo que tiene dentro. Ignora mayúsculas. */
function seSolapan(a: string, b: string): boolean {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x === y || x.startsWith(y + "/") || y.startsWith(x + "/");
}

export class Sala extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS reservas (
        repo TEXT, ruta TEXT, usuario TEXT, tarea TEXT, expira INTEGER,
        PRIMARY KEY (repo, ruta, usuario)
      );
      CREATE TABLE IF NOT EXISTS mensajes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo TEXT, de TEXT, texto TEXT, re INTEGER, creado INTEGER
      );
      CREATE TABLE IF NOT EXISTS cursores (
        repo TEXT, usuario TEXT, ultimo INTEGER,
        PRIMARY KEY (repo, usuario)
      );
      CREATE TABLE IF NOT EXISTS miembros (hash TEXT PRIMARY KEY, usuario TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS invitaciones (hash TEXT PRIMARY KEY, expira INTEGER);
      CREATE TABLE IF NOT EXISTS notas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo TEXT, de TEXT, texto TEXT, creado INTEGER
      );
      CREATE TABLE IF NOT EXISTS vistos (usuario TEXT PRIMARY KEY, ultimo INTEGER);
    `);
  }

  private limpiar(ahora: number) {
    this.sql.exec("DELETE FROM reservas WHERE expira < ?", ahora);
    this.sql.exec("DELETE FROM mensajes WHERE creado < ?", ahora - TTL_MENSAJE);
    this.sql.exec("DELETE FROM notas WHERE creado < ?", ahora - TTL_NOTA);
  }

  private reservas(repo: string): Reserva[] {
    return this.sql
      .exec<Reserva>("SELECT ruta, usuario, tarea, expira FROM reservas WHERE repo = ?", repo)
      .toArray();
  }

  private guardar(repo: string, r: Reserva) {
    this.sql.exec(
      `INSERT INTO reservas (repo, ruta, usuario, tarea, expira) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (repo, ruta, usuario) DO UPDATE SET tarea = excluded.tarea, expira = excluded.expira`,
      repo, r.ruta, r.usuario, r.tarea, r.expira,
    );
  }

  private pendientes(repo: string, usuario: string): Mensaje[] {
    return this.sql
      .exec<Mensaje>(
        `SELECT id, de, texto, re, creado FROM mensajes
         WHERE repo = ?1 AND de != ?2
           AND id > COALESCE((SELECT ultimo FROM cursores WHERE repo = ?1 AND usuario = ?2), 0)
         ORDER BY id LIMIT 10`,
        repo, usuario,
      )
      .toArray();
  }

  miembro(hash: string): string | null {
    const [fila] = this.sql.exec<{ usuario: string }>("SELECT usuario FROM miembros WHERE hash = ?", hash).toArray();
    return fila?.usuario ?? null;
  }

  /** Canjea un código de un solo uso por el token cuyo hash se entrega. */
  canjear(codigo: string, nombre: string, hashToken: string, ocupados: string[]): string | null {
    this.sql.exec("DELETE FROM invitaciones WHERE expira < ?", Date.now());
    if (!this.sql.exec("DELETE FROM invitaciones WHERE hash = ? RETURNING hash", codigo).toArray().length) return null;
    const usados = new Set([
      ...ocupados,
      ...this.sql.exec<{ usuario: string }>("SELECT usuario FROM miembros").toArray().map((f) => f.usuario),
    ]);
    let usuario = nombre;
    for (let i = 2; usados.has(usuario); i++) usuario = `${nombre}-${i}`;
    this.sql.exec("INSERT INTO miembros (hash, usuario) VALUES (?, ?)", hashToken, usuario);
    return usuario;
  }

  invitar(hashCodigo: string) {
    this.sql.exec("INSERT INTO invitaciones (hash, expira) VALUES (?, ?)", hashCodigo, Date.now() + TTL_INVITACION);
  }

  /** Anota la actividad como mucho cada 30 s, para no gastar escrituras. */
  private presente(usuario: string, ahora: number) {
    this.sql.exec(
      `INSERT INTO vistos (usuario, ultimo) VALUES (?, ?)
       ON CONFLICT (usuario) DO UPDATE SET ultimo = excluded.ultimo WHERE excluded.ultimo - ultimo > 30000`,
      usuario, ahora,
    );
  }

  atender(usuario: string, accion: string, cuerpo: Cuerpo): object {
    const ahora = Date.now();
    const repo = texto(cuerpo.repo, "repo", 100);
    this.limpiar(ahora);
    this.presente(usuario, ahora);

    const ajenas = () => this.reservas(repo).filter((r) => r.usuario !== usuario);

    switch (accion) {
      // Hook antes de editar: comprueba el choque y, si no lo hay, reserva.
      case "tocar": {
        const destino = ruta(cuerpo.ruta);
        const choque = ajenas().find((r) => seSolapan(r.ruta, destino));
        if (choque) return { choque };
        const propia = this.reservas(repo).find(
          (r) => r.usuario === usuario && seSolapan(r.ruta, destino) && destino.length >= r.ruta.length,
        );
        this.guardar(repo, {
          ruta: propia?.ruta ?? destino,
          usuario,
          tarea: propia?.tarea ?? "editando",
          expira: ahora + TTL_RESERVA,
        });
        return { choque: null };
      }
      case "reservar": {
        const tarea = texto(cuerpo.tarea, "tarea", 200);
        const rutas = cuerpo.rutas;
        if (!Array.isArray(rutas) || rutas.length === 0 || rutas.length > 20) {
          throw new Invalido("rutas debe tener entre 1 y 20 elementos");
        }
        const pedidas = rutas.map(ruta);
        const choques = ajenas().filter((r) => pedidas.some((p) => seSolapan(r.ruta, p)));
        if (choques.length) return { ok: false, choques };
        for (const p of pedidas) {
          this.guardar(repo, { ruta: p, usuario, tarea, expira: ahora + TTL_RESERVA });
        }
        return { ok: true, choques: [] };
      }
      case "liberar": {
        const rutas = Array.isArray(cuerpo.rutas) ? cuerpo.rutas.map(ruta) : [];
        const mias = this.reservas(repo).filter((r) => r.usuario === usuario);
        const aBorrar = rutas.length
          ? mias.filter((r) => rutas.some((p) => seSolapan(r.ruta, p)))
          : mias;
        for (const r of aBorrar) {
          this.sql.exec(
            "DELETE FROM reservas WHERE repo = ? AND ruta = ? AND usuario = ?",
            repo, r.ruta, usuario,
          );
        }
        return { liberadas: aBorrar.map((r) => r.ruta) };
      }
      case "enviar": {
        const contenido = texto(cuerpo.texto, "texto", 1000);
        const re = Number.isInteger(cuerpo.re) ? (cuerpo.re as number) : null;
        const { id } = this.sql
          .exec<{ id: number }>(
            "INSERT INTO mensajes (repo, de, texto, re, creado) VALUES (?, ?, ?, ?, ?) RETURNING id",
            repo, usuario, contenido, re, ahora,
          )
          .one();
        return { id };
      }
      case "leer": {
        const mensajes = this.pendientes(repo, usuario);
        const ultimo = mensajes.at(-1)?.id;
        if (ultimo !== undefined) {
          this.sql.exec(
            `INSERT INTO cursores (repo, usuario, ultimo) VALUES (?, ?, ?)
             ON CONFLICT (repo, usuario) DO UPDATE SET ultimo = excluded.ultimo`,
            repo, usuario, ultimo,
          );
        }
        return { mensajes };
      }
      case "anotar": {
        const contenido = texto(cuerpo.texto, "texto", 500);
        this.sql.exec("INSERT INTO notas (repo, de, texto, creado) VALUES (?, ?, ?, ?)", repo, usuario, contenido, ahora);
        return { ok: true };
      }
      // Las más recientes; con palabras, solo las que contengan alguna.
      case "notas": {
        const palabras = String(cuerpo.buscar ?? "").toLowerCase().split(/\s+/).filter((p) => p.length > 2);
        const notas = this.sql
          .exec<{ de: string; texto: string; creado: number }>(
            "SELECT de, texto, creado FROM notas WHERE repo = ? ORDER BY id DESC LIMIT 200", repo,
          )
          .toArray()
          .filter((n) => !palabras.length || palabras.some((p) => n.texto.toLowerCase().includes(p)));
        return { notas: notas.slice(0, 5) };
      }
      case "estado":
        return {
          yo: usuario,
          reservas: this.reservas(repo),
          sinLeer: this.pendientes(repo, usuario).length,
          gente: this.sql
            .exec<{ usuario: string; ultimo: number }>("SELECT usuario, ultimo FROM vistos WHERE usuario != ?", usuario)
            .toArray(),
        };
      default:
        throw new Invalido(`acción desconocida: ${accion}`);
    }
  }

  /** Los errores de validación se devuelven como dato: no cruzan bien el RPC. */
  pedir(usuario: string, accion: string, cuerpo: Cuerpo): { status: number; json: object } {
    try {
      return { status: 200, json: this.atender(usuario, accion, cuerpo) };
    } catch (e) {
      if (e instanceof Invalido) return { status: 400, json: { error: e.message } };
      throw e;
    }
  }
}

async function resumen(valor: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(valor));
}

const hex = (datos: ArrayBuffer | Uint8Array) =>
  [...new Uint8Array(datos)].map((b) => b.toString(16).padStart(2, "0")).join("");
const huella = async (valor: string) => hex(await resumen(valor));
const azar = (bytes: number) => hex(crypto.getRandomValues(new Uint8Array(bytes)));

/** Personas definidas en el secreto TOKENS (quien creó la sala). */
function fijos(tokens: string | undefined) {
  return (tokens ?? "").split(",").flatMap((par) => {
    const corte = par.indexOf(":");
    return corte < 1 ? [] : [{ usuario: par.slice(0, corte).trim(), token: par.slice(corte + 1).trim() }];
  });
}

async function identificar(peticion: Request, env: Env, sala: DurableObjectStub<Sala>): Promise<string | null> {
  const token = peticion.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!token) return null;
  const recibido = await resumen(token);
  for (const p of fijos(env.TOKENS)) {
    if (crypto.subtle.timingSafeEqual(recibido, await resumen(p.token))) return p.usuario;
  }
  return sala.miembro(hex(recibido));
}

export default {
  async fetch(peticion, env): Promise<Response> {
    const accion = new URL(peticion.url).pathname.match(/^\/v1\/([a-z]+)$/)?.[1];
    if (peticion.method !== "POST" || !accion) return new Response("no encontrado", { status: 404 });

    const crudo = await peticion.text();
    if (crudo.length > MAX_CUERPO) return Response.json({ error: "petición muy grande" }, { status: 413 });
    let cuerpo: Cuerpo;
    try {
      cuerpo = JSON.parse(crudo);
      if (typeof cuerpo !== "object" || cuerpo === null) throw new Error();
    } catch {
      return Response.json({ error: "JSON no válido" }, { status: 400 });
    }

    const sala = env.SALA.get(env.SALA.idFromName("sala"));

    // Única acción sin token: entrar con un código de invitación.
    if (accion === "unirse") {
      const nombre = String(cuerpo.nombre ?? "").normalize("NFD").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 30) || "compa";
      const token = azar(32);
      const usuario = await sala.canjear(
        await huella(String(cuerpo.codigo ?? "")),
        nombre,
        await huella(token),
        fijos(env.TOKENS).map((p) => p.usuario),
      );
      if (!usuario) return Response.json({ error: "el código no sirve o ya venció; pide otro" }, { status: 403 });
      return Response.json({ usuario, token });
    }

    const usuario = await identificar(peticion, env, sala);
    if (!usuario) return Response.json({ error: "token no válido" }, { status: 401 });

    if (accion === "invitar") {
      const codigo = azar(8);
      await sala.invitar(await huella(codigo));
      return Response.json({ codigo });
    }

    const { status, json } = await sala.pedir(usuario, accion, cuerpo);
    return Response.json(json, { status });
  },
} satisfies ExportedHandler<Env>;
