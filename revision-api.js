// Observaciones de revisión (18-dic-2026): personas de AED y externos dejan notas sobre puntos del recorrido (interior 360 y
// planos). Cada revisor entra con un enlace personal (/?rev=<clave>) que crea un gestor; el servidor guarda solo el hash de
// la clave y la deja en una cookie (HttpOnly). Los gestores además cambian estados y crean o revocan enlaces. El primer
// gestor entra en /revision/ con la clave de la variable REVISION_ADMIN (se configura en Coolify, no va en el repositorio).
// Enlace general (18-dic-2026, pedido del usuario): un mismo enlace para un grupo; quien lo abre escribe su nombre y empresa y
// queda como revisor propio (grupo_id = el enlace). Revocar o vencer el enlace general saca a todos los que entraron por él.
// Base de datos: Postgres de la variable DATABASE_URL; las tablas se crean solas al arrancar.
import pg from 'pg';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { xlsx } from './xlsx.js';

const DB = process.env.DATABASE_URL || '';
const CLAVE_ADMIN = process.env.REVISION_ADMIN || '';
const pool = DB ? new pg.Pool({ connectionString: DB, max: 5 }) : null;
const COOKIE = 'almar_rev';
const MAX_CUERPO = 3 * 1024 * 1024; // la captura del interior va dentro (JPEG reducido)
const MAX_CAPTURA = 1.5 * 1024 * 1024;
const VISTAS = ['interior', 'plano', 'exterior', 'pagina'];
const CATEGORIAS = ['render', 'geometria', 'acabado', 'dato', 'texto', 'otro'];
const PRIORIDADES = ['baja', 'media', 'alta'];
const ESTADOS = ['abierta', 'en_revision', 'resuelta', 'descartada'];
const ROLES = ['revisor', 'gestor'];
const CAT_NOMBRE = { render: 'Render / imagen', geometria: 'Geometría / medidas', acabado: 'Acabado / material', dato: 'Dato comercial', texto: 'Texto', otro: 'Otro' };
const PRIO_NOMBRE = { baja: 'Baja', media: 'Media', alta: 'Alta' };
const ESTADO_NOMBRE = { abierta: 'Abierta', en_revision: 'En revisión', resuelta: 'Resuelta', descartada: 'Descartada' };

const hash = (t) => createHash('sha256').update(t).digest('hex');
const claveAdmin = () => hash(`almar-admin:${CLAVE_ADMIN}`); // lo que lleva la cookie del gestor que entra con la clave

let listo = null;
const preparar = () => (listo ??= pool.query(`
  CREATE TABLE IF NOT EXISTS revisores (
    id serial PRIMARY KEY, nombre text NOT NULL, empresa text, rol text NOT NULL, token_hash text NOT NULL UNIQUE,
    creado timestamptz NOT NULL DEFAULT now(), creado_por text, vence timestamptz, revocado timestamptz, ultimo_acceso timestamptz);
  CREATE TABLE IF NOT EXISTS observaciones (
    id serial PRIMARY KEY, creado timestamptz NOT NULL DEFAULT now(), revisor_id int NOT NULL REFERENCES revisores(id),
    autor text NOT NULL, empresa text, vista text NOT NULL, torre int, apto int, toma text, plano text, pos jsonb NOT NULL,
    texto text NOT NULL, categoria text NOT NULL, prioridad text NOT NULL, estado text NOT NULL DEFAULT 'abierta',
    version text, pagina text, navegador text, pantalla text, captura bytea, actualizado timestamptz, actualizado_por text);
  CREATE TABLE IF NOT EXISTS respuestas (
    id serial PRIMARY KEY, observacion_id int NOT NULL REFERENCES observaciones(id) ON DELETE CASCADE,
    revisor_id int NOT NULL REFERENCES revisores(id), autor text NOT NULL, texto text, estado text,
    creado timestamptz NOT NULL DEFAULT now());
  ALTER TABLE revisores ADD COLUMN IF NOT EXISTS tipo text NOT NULL DEFAULT 'personal';
  ALTER TABLE revisores ADD COLUMN IF NOT EXISTS grupo_id int REFERENCES revisores(id);`).catch((e) => { listo = null; throw e; }));
if (pool) preparar().catch((e) => console.error(new Date().toISOString(), 'Revisión: no se pudo preparar la base', e.message));

// --- utilidades HTTP
const json = (res, estado, datos, extra = {}) => {
  res.writeHead(estado, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
  res.end(JSON.stringify(datos));
};
const leerCuerpo = (req) => new Promise((ok, mal) => {
  let n = 0; const partes = [];
  req.on('data', (c) => { n += c.length; if (n > MAX_CUERPO) { mal(Object.assign(new Error('Demasiado grande'), { estado: 413 })); req.destroy(); } else partes.push(c); });
  req.on('end', () => { try { ok(n ? JSON.parse(Buffer.concat(partes).toString('utf8')) : {}); } catch { mal(Object.assign(new Error('JSON inválido'), { estado: 400 })); } });
  req.on('error', mal);
});
const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
const segura = (req) => (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
const ponerCookie = (req, valor, maxAge) => `${COOKIE}=${encodeURIComponent(valor)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${segura(req) ? '; Secure' : ''}`;
const origen = (req) => `${segura(req) ? 'https' : 'http'}://${req.headers['x-forwarded-host'] || req.headers.host}`;
const texto = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const entero = (v) => (Number.isInteger(Number(v)) && v !== '' && v !== null && v !== undefined ? Number(v) : null);

// envíos por revisor: hasta 60 observaciones o respuestas por hora (memoria del proceso)
const envios = new Map();
const permitido = (id) => {
  const ahora = Date.now(), l = (envios.get(id) || []).filter((t) => ahora - t < 3600e3);
  if (l.length >= 60) return false;
  l.push(ahora); envios.set(id, l); return true;
};
// intentos de la clave de administración: 10 por hora por IP
const intentos = new Map();
const registros = new Map(); // personas nuevas por enlace general: 20 por hora por IP
const ip = (req) => (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;

// vigente: sin revocar ni vencer, y si entró por un enlace general, que ese enlace también siga vigente
const VIGENTE = `v.revocado IS NULL AND (v.vence IS NULL OR v.vence > now()) AND (v.grupo_id IS NULL OR EXISTS (SELECT 1 FROM revisores g
  WHERE g.id = v.grupo_id AND g.revocado IS NULL AND (g.vence IS NULL OR g.vence > now())))`;
async function quien(req) {
  const t = cookies(req)[COOKIE];
  if (!t) return null;
  const { rows } = await pool.query(`UPDATE revisores v SET ultimo_acceso = now() WHERE v.token_hash = $1 AND v.tipo = 'personal'
    AND ${VIGENTE} RETURNING id, nombre, empresa, rol`, [hash(t)]);
  return rows[0] ?? null;
}

const CAMPOS = `o.id, o.creado, o.autor, o.empresa, o.vista, o.torre, o.apto, o.toma, o.plano, o.pos, o.texto, o.categoria,
  o.prioridad, o.estado, o.version, o.actualizado, o.actualizado_por, o.captura IS NOT NULL AS captura,
  (SELECT count(*)::int FROM respuestas r WHERE r.observacion_id = o.id AND r.texto IS NOT NULL) AS respuestas`;

function validarPos(vista, pos) {
  if (!pos || typeof pos !== 'object') return null;
  const n = (v, a, b) => typeof v === 'number' && Number.isFinite(v) && v >= a && v <= b;
  if (vista === 'interior' && n(pos.yaw, -10, 10) && n(pos.pitch, -2, 2)) return { yaw: pos.yaw, pitch: pos.pitch };
  if (vista === 'plano' && n(pos.x, 0, 1) && n(pos.y, 0, 1)) return { x: pos.x, y: pos.y };
  // exterior: punto del modelo en coordenadas de la escena y ángulo de la toma de la órbita
  if (vista === 'exterior' && n(pos.x, -5000, 5000) && n(pos.y, -5000, 5000) && n(pos.z, -5000, 5000) && n(pos.angulo, 0, 360)) {
    return { x: pos.x, y: pos.y, z: pos.z, angulo: pos.angulo };
  }
  // exterior sin modelo en ese punto (cielo, mar, bosque lejano): fracción de la pantalla de la órbita, solo en esa toma
  if (vista === 'exterior' && n(pos.u, 0, 1) && n(pos.v, 0, 1) && n(pos.angulo, 0, 360)) return { u: pos.u, v: pos.v, angulo: pos.angulo };
  // cualquier otra parte de la página: elemento (ruta CSS), punto dentro de él, sección, dirección y texto del elemento
  if (vista === 'pagina' && typeof pos.sel === 'string' && pos.sel && pos.sel.length <= 600 && n(pos.x, 0, 1) && n(pos.y, 0, 1)) {
    const t = (v, m) => (typeof v === 'string' ? v.slice(0, m) : '');
    return { sel: pos.sel, x: pos.x, y: pos.y, sec: t(pos.sec, 40), ruta: t(pos.ruta, 300).startsWith('#') ? t(pos.ruta, 300) : '#inicio', txt: t(pos.txt, 120) };
  }
  return null;
}

// Atiende /api/revision/*; devuelve false si la ruta no es suya
export async function revision(req, res, url) {
  const p = url.pathname;
  if (!p.startsWith('/api/revision/')) return false;
  if (!pool) return json(res, 503, { error: 'Revisión sin base de datos (falta DATABASE_URL)' }), true;
  try {
    await preparar();
    const r = p.slice('/api/revision/'.length).split('/');
    const m = req.method;

    // entrar con el enlace: el personal deja su clave en la cookie; el general pide nombre y empresa (registro) y crea la
    // persona con una clave propia, que es la que queda en la cookie
    if (r[0] === 'entrar' && m === 'POST') {
      const b = await leerCuerpo(req), token = b.token;
      if (typeof token !== 'string' || token.length < 20 || token.length > 200) return json(res, 400, { error: 'Enlace inválido' }), true;
      const { rows } = await pool.query(`SELECT v.id, v.nombre, v.empresa, v.rol, v.tipo, v.vence FROM revisores v WHERE v.token_hash = $1 AND ${VIGENTE}`, [hash(token)]);
      const e = rows[0];
      if (!e) return json(res, 401, { error: 'El enlace no es válido o ya venció' }), true;
      if (e.tipo === 'personal') {
        await pool.query('UPDATE revisores SET ultimo_acceso = now() WHERE id = $1', [e.id]);
        return json(res, 200, { nombre: e.nombre, empresa: e.empresa, rol: e.rol }, { 'Set-Cookie': ponerCookie(req, token, 400 * 86400) }), true;
      }
      const nombre = texto(b.nombre, 120), empresa = texto(b.empresa, 120) || null;
      if (!nombre) return json(res, 200, { registro: true, grupo: e.nombre }), true;
      const a = ip(req), ahora = Date.now(), l = (registros.get(a) || []).filter((t) => ahora - t < 3600e3);
      if (l.length >= 20) return json(res, 429, { error: 'Demasiados registros seguidos; intenta en un rato' }), true;
      l.push(ahora); registros.set(a, l);
      const propio = randomBytes(24).toString('base64url');
      await pool.query(`INSERT INTO revisores (nombre, empresa, rol, token_hash, creado_por, vence, grupo_id, ultimo_acceso)
        VALUES ($1, $2, 'revisor', $3, $4, $5, $6, now())`, [nombre, empresa, hash(propio), `Enlace general: ${e.nombre}`, e.vence, e.id]);
      return json(res, 200, { nombre, empresa, rol: 'revisor' }, { 'Set-Cookie': ponerCookie(req, propio, 400 * 86400) }), true;
    }
    if (r[0] === 'salir' && m === 'POST') return json(res, 200, {}, { 'Set-Cookie': ponerCookie(req, '', 0) }), true;
    // primer gestor: clave de REVISION_ADMIN
    if (r[0] === 'admin' && r[1] === 'entrar' && m === 'POST') {
      const a = ip(req), ahora = Date.now(), l = (intentos.get(a) || []).filter((t) => ahora - t < 3600e3);
      if (l.length >= 10) return json(res, 429, { error: 'Demasiados intentos; espera una hora' }), true;
      l.push(ahora); intentos.set(a, l);
      const { clave } = await leerCuerpo(req);
      const ok = CLAVE_ADMIN.length >= 12 && typeof clave === 'string'
        && timingSafeEqual(Buffer.from(hash(clave)), Buffer.from(hash(CLAVE_ADMIN)));
      if (!ok) return json(res, 401, { error: CLAVE_ADMIN.length >= 12 ? 'Clave incorrecta' : 'Falta REVISION_ADMIN en el servidor' }), true;
      const t = claveAdmin();
      await pool.query(`INSERT INTO revisores (nombre, empresa, rol, token_hash, creado_por) VALUES ('Administración', 'AED', 'gestor', $1, 'REVISION_ADMIN')
        ON CONFLICT (token_hash) DO UPDATE SET revocado = NULL, rol = 'gestor'`, [hash(t)]);
      return json(res, 200, { nombre: 'Administración', empresa: 'AED', rol: 'gestor' }, { 'Set-Cookie': ponerCookie(req, t, 30 * 86400) }), true;
    }

    const yo = await quien(req);
    if (!yo) return json(res, 401, { error: 'Sin acceso de revisión' }), true;
    const gestor = yo.rol === 'gestor';
    if (r[0] === 'yo' && m === 'GET') return json(res, 200, { nombre: yo.nombre, empresa: yo.empresa, rol: yo.rol }), true;

    // --- observaciones
    if (r[0] === 'observaciones') {
      const id = entero(r[1]);
      if (!r[1] && m === 'GET') {
        const { rows } = await pool.query(`SELECT ${CAMPOS} FROM observaciones o ORDER BY o.creado DESC LIMIT 2000`);
        return json(res, 200, rows), true;
      }
      if (!r[1] && m === 'POST') {
        if (!permitido(yo.id)) return json(res, 429, { error: 'Demasiados envíos seguidos; intenta en un rato' }), true;
        const b = await leerCuerpo(req);
        const vista = VISTAS.includes(b.vista) ? b.vista : null, pos = vista && validarPos(vista, b.pos);
        const tx = texto(b.texto, 2000);
        if (!vista || !pos || !tx || !CATEGORIAS.includes(b.categoria) || !PRIORIDADES.includes(b.prioridad)) return json(res, 400, { error: 'Faltan datos de la observación' }), true;
        let captura = null;
        if (typeof b.captura === 'string' && b.captura) {
          const mm = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(b.captura);
          captura = mm ? Buffer.from(mm[1], 'base64') : null;
          if (!captura || captura.length > MAX_CAPTURA || captura[0] !== 0xff || captura[1] !== 0xd8) return json(res, 400, { error: 'Captura inválida' }), true;
        }
        const { rows } = await pool.query(`INSERT INTO observaciones (revisor_id, autor, empresa, vista, torre, apto, toma, plano, pos, texto,
          categoria, prioridad, version, pagina, navegador, pantalla, captura) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
          [yo.id, yo.nombre, yo.empresa, vista, entero(b.torre), entero(b.apto), texto(b.toma, 80) || null, texto(b.plano, 500) || null, pos, tx,
            b.categoria, b.prioridad, texto(b.version, 80) || null, texto(b.pagina, 500) || null, texto(req.headers['user-agent'], 300) || null,
            texto(b.pantalla, 40) || null, captura]);
        const o = await pool.query(`SELECT ${CAMPOS} FROM observaciones o WHERE o.id = $1`, [rows[0].id]);
        return json(res, 201, o.rows[0]), true;
      }
      if (id && !r[2] && m === 'GET') {
        const o = await pool.query(`SELECT ${CAMPOS} FROM observaciones o WHERE o.id = $1`, [id]);
        if (!o.rows[0]) return json(res, 404, { error: 'No existe' }), true;
        const h = await pool.query('SELECT id, autor, texto, estado, creado FROM respuestas WHERE observacion_id = $1 ORDER BY creado', [id]);
        return json(res, 200, { ...o.rows[0], historial: h.rows }), true;
      }
      if (id && r[2] === 'captura' && m === 'GET') {
        const o = await pool.query('SELECT captura FROM observaciones WHERE id = $1', [id]);
        if (!o.rows[0]?.captura) { res.writeHead(404); res.end(); return true; }
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400' });
        res.end(o.rows[0].captura); return true;
      }
      // respuesta de cualquier revisor; el gestor puede además cambiar el estado en el mismo envío
      if (id && r[2] === 'respuestas' && m === 'POST') {
        if (!permitido(yo.id)) return json(res, 429, { error: 'Demasiados envíos seguidos; intenta en un rato' }), true;
        const b = await leerCuerpo(req);
        const tx = texto(b.texto, 2000) || null, estado = b.estado ? (gestor && ESTADOS.includes(b.estado) ? b.estado : undefined) : null;
        if (estado === undefined) return json(res, 403, { error: 'Solo un gestor cambia el estado' }), true;
        if (!tx && !estado) return json(res, 400, { error: 'Escribe una respuesta' }), true;
        const o = await pool.query('SELECT estado FROM observaciones WHERE id = $1', [id]);
        if (!o.rows[0]) return json(res, 404, { error: 'No existe' }), true;
        const cambia = estado && estado !== o.rows[0].estado ? estado : null;
        if (!tx && !cambia) return json(res, 200, { ok: true }), true;
        await pool.query('INSERT INTO respuestas (observacion_id, revisor_id, autor, texto, estado) VALUES ($1,$2,$3,$4,$5)', [id, yo.id, yo.nombre, tx, cambia]);
        await pool.query(`UPDATE observaciones SET actualizado = now(), actualizado_por = $2${cambia ? ', estado = $3' : ''} WHERE id = $1`,
          cambia ? [id, yo.nombre, cambia] : [id, yo.nombre]);
        return json(res, 201, { ok: true }), true;
      }
    }

    // --- exportar a Excel (solo gestores), con el filtro de estado del panel
    if (r[0] === 'exportar.xlsx' && m === 'GET') {
      if (!gestor) return json(res, 403, { error: 'Solo gestores' }), true;
      const f = url.searchParams.get('estado') || 'todas';
      const cond = f === 'activas' ? "WHERE o.estado IN ('abierta','en_revision')" : ESTADOS.includes(f) ? 'WHERE o.estado = $1' : '';
      const { rows } = await pool.query(`SELECT ${CAMPOS}, (SELECT r.texto FROM respuestas r WHERE r.observacion_id = o.id AND r.texto IS NOT NULL
        ORDER BY r.creado DESC LIMIT 1) AS ultima FROM observaciones o ${cond} ORDER BY o.id`, ESTADOS.includes(f) ? [f] : []);
      const base = origen(req), dia = new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit' });
      const hora = new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit', hour12: false });
      const ubic = (o) => (o.vista === 'exterior' ? `Vista exterior ${o.pos.angulo}°` : o.vista === 'interior' ? `Interior · ${(o.toma || '').replace(/_/g, ' ')}`
        : o.vista === 'pagina' ? `Página · ${o.pos.sec || ''}${o.pos.txt ? ` · «${o.pos.txt}»` : ''}` : 'Plano');
      const enlace = (o) => (o.vista === 'exterior' ? `${base}/#disponibilidad` : o.vista === 'pagina' ? `${base}/${o.pos.ruta}` : o.apto
        ? `${base}/#disponibilidad/torre-${o.torre}/${o.apto}${o.vista === 'interior' && o.toma ? `/${o.toma}` : ''}` : `${base}/`);
      const archivo = xlsx('Observaciones', [
        ['N°', 6], ['Fecha', 11], ['Hora', 7], ['Autor', 20], ['Empresa', 18], ['Vista', 22], ['Torre', 7], ['Apto', 7],
        ['Observación', 60], ['Categoría', 18], ['Prioridad', 10], ['Estado', 12], ['Respuestas', 11], ['Última respuesta', 45],
        ['Actualizado por', 18], ['Captura', 40], ['Dónde', 40],
      ], rows.map((o) => [o.id, dia.format(o.creado), hora.format(o.creado), o.autor, o.empresa || '', ubic(o), o.torre ?? '', o.apto ?? '',
        o.texto, CAT_NOMBRE[o.categoria] || o.categoria, PRIO_NOMBRE[o.prioridad] || o.prioridad, ESTADO_NOMBRE[o.estado] || o.estado,
        o.respuestas, o.ultima || '', o.actualizado_por || '', o.captura ? `${base}/api/revision/observaciones/${o.id}/captura` : '', enlace(o)]));
      const nombre = `Almar_observaciones_${dia.format(new Date()).split('/').reverse().join('-')}.xlsx`;
      res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="${nombre}"`, 'Content-Length': archivo.length });
      res.end(archivo); return true;
    }

    // --- enlaces (solo gestores)
    if (r[0] === 'enlaces') {
      if (!gestor) return json(res, 403, { error: 'Solo gestores' }), true;
      const id = entero(r[1]);
      if (!r[1] && m === 'GET') {
        const { rows } = await pool.query(`SELECT v.id, v.nombre, v.empresa, v.rol, v.tipo, v.grupo_id, v.creado, v.creado_por, v.vence, v.revocado,
          v.ultimo_acceso, (SELECT count(*)::int FROM observaciones o WHERE o.revisor_id = v.id) AS observaciones,
          (SELECT count(*)::int FROM revisores p WHERE p.grupo_id = v.id) AS personas
          FROM revisores v WHERE v.creado_por IS DISTINCT FROM 'REVISION_ADMIN' ORDER BY v.creado DESC`);
        return json(res, 200, rows), true;
      }
      if (!r[1] && m === 'POST') {
        const b = await leerCuerpo(req);
        const general = b.tipo === 'general';
        const nombre = texto(b.nombre, 120), empresa = general ? null : texto(b.empresa, 120) || null;
        const rol = general ? 'revisor' : ROLES.includes(b.rol) ? b.rol : null;
        const dias = b.dias === null || b.dias === '' || b.dias === undefined ? null : entero(b.dias);
        if (!nombre || !rol || (dias !== null && (dias < 1 || dias > 730))) return json(res, 400, { error: 'Revisa nombre, rol y vigencia' }), true;
        const token = randomBytes(24).toString('base64url');
        const { rows } = await pool.query(`INSERT INTO revisores (nombre, empresa, rol, token_hash, creado_por, tipo, vence)
          VALUES ($1,$2,$3,$4,$5,$6, CASE WHEN $7::int IS NULL THEN NULL ELSE now() + make_interval(days => $7::int) END) RETURNING id`,
          [nombre, empresa, rol, hash(token), yo.nombre, general ? 'general' : 'personal', dias]);
        // la clave solo se muestra esta vez: en la base queda su hash
        return json(res, 201, { id: rows[0].id, enlace: `${origen(req)}/?rev=${token}` }), true;
      }
      if (id && r[2] === 'revocar' && m === 'POST') {
        // revocar un enlace general revoca también a quienes entraron por él
        await pool.query('UPDATE revisores SET revocado = now() WHERE (id = $1 OR grupo_id = $1) AND revocado IS NULL', [id]);
        return json(res, 200, { ok: true }), true;
      }
    }
    return json(res, 404, { error: 'No existe' }), true;
  } catch (e) {
    if (e.estado) return json(res, e.estado, { error: e.message }), true;
    console.error(new Date().toISOString(), 'Revisión', e.message);
    return json(res, 500, { error: 'Error del servidor' }), true;
  }
}
