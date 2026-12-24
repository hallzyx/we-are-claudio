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
type Mensaje = { id: number; de: string; texto: string; re: number | null; creado: number; origen: string | null };
/** Desde dónde habla una sesión. Solo llega en proyectos compartidos. */
type Aqui = { repo: string; rama: string; zona: string; tarea: string };
type Sesion = { usuario: string; repo: string; rama: string; zonas: string; tarea: string; ultimo: number };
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

function leerAqui(valor: unknown): Aqui | null {
  const a = valor as Record<string, unknown> | null | undefined;
  if (!a || typeof a.repo !== "string" || !a.repo) return null;
  const corto = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  return { repo: corto(a.repo, 100), rama: corto(a.rama, 100), zona: corto(a.zona, 100), tarea: corto(a.tarea, 150) };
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
      CREATE TABLE IF NOT EXISTS leidos (usuario TEXT, id INTEGER, PRIMARY KEY (usuario, id));
      CREATE TABLE IF NOT EXISTS presencia (
        usuario TEXT, repo TEXT, rama TEXT, zonas TEXT, tarea TEXT, ultimo INTEGER,
        PRIMARY KEY (usuario, repo)
      );
      CREATE TABLE IF NOT EXISTS avisos (usuario TEXT, clave TEXT, expira INTEGER, PRIMARY KEY (usuario, clave));
      CREATE TABLE IF NOT EXISTS miembros (hash TEXT PRIMARY KEY, usuario TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS invitaciones (hash TEXT PRIMARY KEY, expira INTEGER);
      CREATE TABLE IF NOT EXISTS notas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo TEXT, de TEXT, texto TEXT, creado INTEGER
      );
      CREATE TABLE IF NOT EXISTS vistos (usuario TEXT PRIMARY KEY, ultimo INTEGER);
    `);
    // Columnas añadidas después de la primera versión.
    this.columna("mensajes", "origen");
    this.columna("mensajes", "para");
    this.columna("notas", "origen");
  }

  private columna(tabla: string, nombre: string) {
    try {
      this.sql.exec(`ALTER TABLE ${tabla} ADD COLUMN ${nombre} TEXT`);
    } catch (e) {
      if (!String(e).includes("duplicate column")) throw e;
    }
  }

  private limpiar(ahora: number) {
    this.sql.exec("DELETE FROM reservas WHERE expira < ?", ahora);
    this.sql.exec("DELETE FROM mensajes WHERE creado < ?", ahora - TTL_MENSAJE);
    this.sql.exec("DELETE FROM notas WHERE creado < ?", ahora - TTL_NOTA);
    this.sql.exec("DELETE FROM leidos WHERE id NOT IN (SELECT id FROM mensajes)");
    this.sql.exec("DELETE FROM presencia WHERE ultimo < ?", ahora - TTL_RESERVA);
    this.sql.exec("DELETE FROM avisos WHERE expira < ?", ahora);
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

  /**
   * Sin leer. Un mensaje dirigido a un repo solo lo recibe la sesión de ese repo,
   * salvo que se pidan todos.
   */
  private pendientes(canal: string, usuario: string, repo: string | null, todos = false): Mensaje[] {
    return this.sql
      .exec<Mensaje>(
        `SELECT id, de, texto, re, creado, origen FROM mensajes
         WHERE repo = ?1 AND de != ?2
           AND id NOT IN (SELECT id FROM leidos WHERE usuario = ?2)
           AND (?4 = 1 OR para IS NULL OR para = ?3)
         ORDER BY id LIMIT 10`,
        canal, usuario, repo, todos ? 1 : 0,
      )
      .toArray();
  }

  private sesiones(usuario: string): Sesion[] {
    return this.sql.exec<Sesion>("SELECT * FROM presencia WHERE usuario != ?", usuario).toArray();
  }

  /** Recuerda dónde está esta sesión. Escribe solo si algo cambió o pasaron 30 s. */
  private ubicar(usuario: string, aqui: Aqui, ahora: number) {
    const [antes] = this.sql
      .exec<Sesion>("SELECT * FROM presencia WHERE usuario = ? AND repo = ?", usuario, aqui.repo)
      .toArray();
    const zonas = [aqui.zona, ...(antes?.zonas.split(",") ?? [])].filter((z, i, t) => z && t.indexOf(z) === i)
      .slice(0, 5)
      .join(",");
    const tarea = aqui.tarea || antes?.tarea || "";
    if (antes && antes.rama === aqui.rama && antes.zonas === zonas && antes.tarea === tarea && ahora - antes.ultimo < 30000) {
      return;
    }
    this.sql.exec(
      `INSERT OR REPLACE INTO presencia (usuario, repo, rama, zonas, tarea, ultimo) VALUES (?, ?, ?, ?, ?, ?)`,
      usuario, aqui.repo, aqui.rama, zonas, tarea, ahora,
    );
  }

  /** Personas en la misma zona de las que todavía no se avisó. */
  private cerca(usuario: string, aqui: Aqui, ahora: number): Sesion[] {
    if (!aqui.zona || aqui.zona === ".") return [];
    return this.sesiones(usuario)
      .filter((s) => s.repo === aqui.repo && s.zonas.split(",").includes(aqui.zona))
      .filter((s) => {
        const clave = [s.usuario, aqui.repo, aqui.zona].join("|");
        return this.sql
          .exec("INSERT OR IGNORE INTO avisos (usuario, clave, expira) VALUES (?, ?, ?) RETURNING clave", usuario, clave, ahora + TTL_RESERVA)
          .toArray().length > 0;
      });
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
    const aqui = leerAqui(cuerpo.aqui);
    if (aqui) this.ubicar(usuario, aqui, ahora);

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
        return { choque: null, cerca: aqui ? this.cerca(usuario, aqui, ahora) : [] };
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
        // Una respuesta vuelve al repo desde el que preguntaron; una pregunta va
        // al repo indicado o, si alguien más está en el mismo, a ese.
        let para = typeof cuerpo.para === "string" && cuerpo.para ? cuerpo.para.slice(0, 100) : null;
        if (re !== null) {
          const [original] = this.sql.exec<{ origen: string | null }>("SELECT origen FROM mensajes WHERE id = ?", re).toArray();
          para = original?.origen ?? null;
        } else if (!para && aqui && this.sesiones(usuario).some((s) => s.repo === aqui.repo)) {
          para = aqui.repo;
        }
        const { id } = this.sql
          .exec<{ id: number }>(
            "INSERT INTO mensajes (repo, de, texto, re, creado, origen, para) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id",
            repo, usuario, contenido, re, ahora, aqui?.repo ?? null, para,
          )
          .one();
        return { id, para };
      }
      case "leer": {
        const mensajes = this.pendientes(repo, usuario, aqui?.repo ?? null, cuerpo.todos === true);
        for (const m of mensajes) {
          this.sql.exec("INSERT OR IGNORE INTO leidos (usuario, id) VALUES (?, ?)", usuario, m.id);
        }
        return { mensajes };
      }
      case "anotar": {
        const contenido = texto(cuerpo.texto, "texto", 500);
        this.sql.exec(
          "INSERT INTO notas (repo, de, texto, creado, origen) VALUES (?, ?, ?, ?, ?)",
          repo, usuario, contenido, ahora, aqui?.repo ?? null,
        );
        return { ok: true };
      }
      // Las más recientes; con palabras, solo las que contengan alguna.
      case "notas": {
        const palabras = String(cuerpo.buscar ?? "").toLowerCase().split(/\s+/).filter((p) => p.length > 2);
        const notas = this.sql
          .exec<{ de: string; texto: string; creado: number; origen: string | null }>(
            "SELECT de, texto, creado, origen FROM notas WHERE repo = ? ORDER BY id DESC LIMIT 200", repo,
          )
          .toArray()
          .filter((n) => !palabras.length || palabras.some((p) => `${n.origen ?? ""} ${n.texto}`.toLowerCase().includes(p)));
        return { notas: notas.slice(0, 5) };
      }
      case "estado":
        return {
          yo: usuario,
          reservas: this.reservas(repo),
          sinLeer: this.pendientes(repo, usuario, aqui?.repo ?? null).length,
          enTotal: this.pendientes(repo, usuario, null, true).length,
          gente: this.sql
            .exec<{ usuario: string; ultimo: number }>("SELECT usuario, ultimo FROM vistos WHERE usuario != ?", usuario)
            .toArray(),
          sesiones: this.sesiones(usuario),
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
