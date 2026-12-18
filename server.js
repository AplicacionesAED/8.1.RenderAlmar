// Servidor de producción (reemplaza a nginx, 15-dic-2026): sirve la página ya construida (dist/) y /api/unidades, que lee
// las unidades de Almar en HubSpot con el token de la variable de entorno HUBSPOT_TOKEN (app privada de HubSpot, solo
// lectura; se configura en Coolify y nunca llega al navegador). Las respuestas de HubSpot se guardan 5 minutos.
// Observaciones de revisión en /api/revision/* (revision-api.js, con Postgres de DATABASE_URL). Única dependencia: pg.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { revision } from './revision-api.js';

const RAIZ = join(fileURLToPath(new URL('.', import.meta.url)), 'dist');
const PUERTO = Number(process.env.PORT || 80);
const TOKEN = process.env.HUBSPOT_TOKEN || '';
const API = process.env.HUBSPOT_API || 'https://api.hubapi.com'; // solo para pruebas con un HubSpot simulado
const PROYECTO = '59178646671'; // proyecto Almar en HubSpot
const UNIDAD = 'p50442232_unt_unidad', PROYECTOS = 'p50442232_proyectos';
const PLAN_BASE = 'https://50442232.fs1.hubspotusercontent-na1.net/hubfs/50442232/PLANOS%20POR%20TIPO%20APARTAMENTO%20ALMAR/';
const CARPETA = { 1: 'Lote%2016/', 2: 'Lote%2021/' };
const CACHE_MS = 5 * 60 * 1000;

// --- HubSpot
const hs = async (ruta, opc = {}) => {
  const r = await fetch(`${API}${ruta}`, {
    ...opc, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`HubSpot ${r.status} en ${ruta.split('?')[0]}`);
  return r.json();
};
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
// mismo formato que data/almar_units.json: t torre, n número, f piso, s estado, tipo, pa/te/at áreas, al habitaciones,
// ba baños, p plano (archivo dentro de la carpeta del lote, o la dirección completa si está en otra parte)
function unidad(p) {
  const m = /Torre\s*(\d+)\s*-\s*(\d+)/.exec(p.codigo_unidad || '');
  if (!m) return null;
  const t = Number(m[1]), n = Number(m[2]), base = PLAN_BASE + (CARPETA[t] || '');
  const plano = p.floor_plan_link || '';
  return {
    t, n, f: num(p.piso) ?? Math.floor(n / 100), s: p.unit_status || 'Pendiente',
    tipo: (p.tipo_de_apartamento || '').replace(/^Tipo\s+/i, '') || null,
    pa: num(p.private_area_m2), te: num(p.terrace_area_m2), at: num(p.built_area_m2),
    al: num(p.number_bedrooms), ba: num(p.number_bathrooms),
    p: plano.startsWith(base) ? plano.slice(base.length) : plano,
  };
}
async function leerUnidades() {
  const ids = [];
  let after;
  do { // unidades asociadas al proyecto (por páginas)
    const r = await hs(`/crm/v4/objects/${PROYECTOS}/${PROYECTO}/associations/${UNIDAD}?limit=500${after ? `&after=${after}` : ''}`);
    r.results.forEach((x) => ids.push(String(x.toObjectId)));
    after = r.paging?.next?.after;
  } while (after);
  const props = ['codigo_unidad', 'piso', 'tipo_de_apartamento', 'unit_status', 'private_area_m2', 'terrace_area_m2',
    'built_area_m2', 'number_bedrooms', 'number_bathrooms', 'floor_plan_link'];
  const unidades = [];
  for (let i = 0; i < ids.length; i += 100) {
    const r = await hs(`/crm/v3/objects/${UNIDAD}/batch/read`, {
      method: 'POST', body: JSON.stringify({ properties: props, inputs: ids.slice(i, i + 100).map((id) => ({ id })) }),
    });
    r.results.forEach((x) => { const u = unidad(x.properties); if (u) unidades.push(u); });
  }
  unidades.sort((a, b) => a.t - b.t || a.n - b.n);
  return unidades;
}
let cache = null, pidiendo = null; // { cuerpo, hora }
async function apiUnidades() {
  if (!TOKEN) return { estado: 503, cuerpo: JSON.stringify({ error: 'Falta HUBSPOT_TOKEN en el servidor' }) };
  if (cache && Date.now() - cache.hora < CACHE_MS) return { estado: 200, cuerpo: cache.cuerpo };
  pidiendo ??= leerUnidades().then((unidades) => {
    if (!unidades.length) throw new Error('HubSpot no devolvió unidades');
    cache = { hora: Date.now(), cuerpo: JSON.stringify({ fuente: 'HubSpot', actualizado: new Date().toISOString(), unidades }) };
  }).finally(() => { pidiendo = null; });
  try { await pidiendo; } catch (e) {
    console.error(new Date().toISOString(), e.message);
    if (cache) return { estado: 200, cuerpo: cache.cuerpo }; // HubSpot falló: se sirve la última lectura buena
    return { estado: 502, cuerpo: JSON.stringify({ error: 'No se pudo leer HubSpot' }) };
  }
  return { estado: 200, cuerpo: cache.cuerpo };
}

// --- Archivos de dist/ (mismas reglas de caché que tenía nginx)
const TIPOS = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.glb': 'model/gltf-binary', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};
const COMPRIMIR = new Set(['.html', '.js', '.css', '.json', '.wasm', '.svg', '.txt']);
const LARGA = /^\/(assets|orbital|orbital_render)\//;
const gz = new Map();
async function archivo(ruta) {
  let rel = normalize(decodeURIComponent(ruta)).replace(/^([/\\])+/, '');
  if (rel.startsWith('..')) return null;
  let f = join(RAIZ, rel);
  try { if ((await stat(f)).isDirectory()) f = join(f, 'index.html'); } catch { return null; }
  try { return { f, datos: await readFile(f) }; } catch { return null; }
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/api/unidades') {
      const { estado, cuerpo } = await apiUnidades();
      res.writeHead(estado, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(cuerpo);
    }
    if (await revision(req, res, url)) return;
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    // como try_files de nginx: el archivo, o index.html para las rutas de la página
    const a = (await archivo(url.pathname)) ?? (await archivo('/index.html'));
    const ext = extname(a.f).toLowerCase();
    const cab = { 'Content-Type': TIPOS[ext] || 'application/octet-stream', Vary: 'Accept-Encoding' };
    if (LARGA.test(url.pathname)) cab['Cache-Control'] = 'public, max-age=31536000, immutable';
    else if (ext === '.html') cab['Cache-Control'] = 'no-cache';
    let cuerpo = a.datos;
    if (COMPRIMIR.has(ext) && /\bgzip\b/.test(req.headers['accept-encoding'] || '') && cuerpo.length > 1024) {
      if (!gz.has(a.f)) gz.set(a.f, gzipSync(cuerpo)); // dist/ no cambia mientras corre el contenedor: se comprime una vez
      cuerpo = gz.get(a.f); cab['Content-Encoding'] = 'gzip';
    }
    cab['Content-Length'] = cuerpo.length;
    res.writeHead(200, cab);
    res.end(req.method === 'HEAD' ? undefined : cuerpo);
  } catch (e) {
    console.error(new Date().toISOString(), e.message);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
}).listen(PUERTO, () => console.log(`Almar en el puerto ${PUERTO}${TOKEN ? '' : ' (sin HUBSPOT_TOKEN: /api/unidades responde 503)'}`));
