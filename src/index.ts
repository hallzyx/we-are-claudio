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
    `);
  }

  private limpiar(ahora: number) {
    this.sql.exec("DELETE FROM reservas WHERE expira < ?", ahora);
    this.sql.exec("DELETE FROM mensajes WHERE creado < ?", ahora - TTL_MENSAJE);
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

  atender(usuario: string, accion: string, cuerpo: Cuerpo): object {
    const ahora = Date.now();
    const repo = texto(cuerpo.repo, "repo", 100);
    this.limpiar(ahora);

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
      case "estado":
        return {
          yo: usuario,
          reservas: this.reservas(repo),
          sinLeer: this.pendientes(repo, usuario).length,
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

async function identificar(peticion: Request, tokens: string): Promise<string | null> {
  const token = peticion.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!token) return null;
  const recibido = await resumen(token);
  for (const par of (tokens ?? "").split(",")) {
    const corte = par.indexOf(":");
    if (corte < 1) continue;
    const esperado = await resumen(par.slice(corte + 1).trim());
    if (crypto.subtle.timingSafeEqual(recibido, esperado)) return par.slice(0, corte).trim();
  }
  return null;
}

export default {
  async fetch(peticion, env): Promise<Response> {
    const accion = new URL(peticion.url).pathname.match(/^\/v1\/([a-z]+)$/)?.[1];
    if (peticion.method !== "POST" || !accion) return new Response("no encontrado", { status: 404 });

    const usuario = await identificar(peticion, env.TOKENS);
    if (!usuario) return Response.json({ error: "token no válido" }, { status: 401 });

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
    const { status, json } = await sala.pedir(usuario, accion, cuerpo);
    return Response.json(json, { status });
  },
} satisfies ExportedHandler<Env>;
