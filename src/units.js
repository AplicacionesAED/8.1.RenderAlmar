import * as THREE from 'three';
import almar from '../data/almar_units.json';
import levels from '../data/almar_levels.json';
import geom from '../data/almar_units_geom.json';
import l16 from '../data/l16_units_geom.json';
import { interiorOf, openInterior } from './interior.js';
import { escribirApto, limpiarApto } from './ruta.js';
import { planoPropio } from './planos.js';
import { zoomable } from './zoom.js';

// Selector de apartamentos de la Torre 2 (Lote 21), portado de visor-oliv-3d (src/almar.js).
// Datos de HubSpot (data/almar_units.json). Cada apartamento es un prisma delimitado (data/almar_units_geom.json),
// medido sobre el GLB del visor (almar_l21_c.glb, centrado en su caja). Aquí se reubica en la escena:
// x y z coinciden al milímetro con el IFC (anchos 30.698 m y 50.594 m); la altura sale de las cotas de piso.
// Torre 1 (Lote 16): 21 apartamentos medidos del IFC (data/l16_units_geom.json, ya en coordenadas de la escena).
// HubSpot registra 24 (8 por piso) y no coincide con el IFC: se toma de HubSpot solo el estado del mismo número;
// área y tipo quedan pendientes.
const TOWER = 2;
const MODEL_TO_SCENE = new THREE.Vector3(825205.374 - 825200, 60.588, -1615128.669 + 1615100);
const MODEL_MIN_Y = -7.528; // mínimo en y del GLB del visor (base de almar_levels.json)

export const STATUS = {
  Disponible: { hex: 0x2fbf71, css: '#2fbf71' },
  Separado: { hex: 0xf2c200, css: '#f2c200' },
  Reservado: { hex: 0xf28c28, css: '#f28c28' },
  Vendido: { hex: 0xe5484d, css: '#e5484d' },
  'No Disponible': { hex: 0x8a94a0, css: '#8a94a0' },
  Pendiente: { hex: 0x5b8def, css: '#5b8def' }, // Torre 1: sin datos comerciales confirmados
};
const fmt = (n) => n.toLocaleString('es-CO', { maximumFractionDigits: 2 });
const key = (u) => `${u.t}-${u.n}`; // los números se repiten entre torres
const code = (u) => `Torre ${u.t} - ${u.n}`;
const planUrl = (u) => planoPropio(u.t, u.n) ?? (/^https?:/.test(u.p) ? u.p : `${almar.planBase}${almar.torres[u.t].carpeta}${u.p}`); // propio (planos.js), o el de HubSpot, que puede venir con la dirección completa

// onPivot(centro, torre, cotaPiso): el apartamento elegido pasa a ser el punto de giro de la cámara; onPivot(null) lo suelta
export function createUnits({ scene, camera, canvas, orbit, onPivot }) {
  const hub1 = (n) => almar.unidades.find((u) => u.t === 1 && u.n === n);
  const t1 = l16.units.map((a) => ({ t: 1, n: a.n, f: a.f, s: hub1(a.n)?.s ?? 'Pendiente', tipo: hub1(a.n)?.tipo, al: hub1(a.n)?.al, g: a.g, geo: a,
    area: (a.u[1] - a.u[0]) * (a.w[1] - a.w[0]) }));
  const units = [...almar.unidades.filter((u) => u.t === TOWER), ...t1];
  const listEl = document.getElementById('list');
  const legendEl = document.getElementById('legend');
  const panel = document.getElementById('panel');

  let active = false, selected = null, hovered = null, filter = null, statusMode = false, torre = TOWER; // torre: pestaña de la lista
  let tipoF = null; // tipología marcada desde Unidades ("Ver disponibilidad"): solo esos apartamentos en la vista
  let habF = null; // filtro por número de habitaciones (fichas de la leyenda)

  // Un prisma por apartamento (rectángulo con su terraza, de la losa del piso a la del siguiente)
  const group = new THREE.Group();
  group.position.copy(MODEL_TO_SCENE);
  group.visible = false;
  scene.add(group);
  const g = geom[TOWER];
  const phi = THREE.MathUtils.degToRad(g.phi), cp = Math.cos(phi), sp = Math.sin(phi);
  const at = (p, q) => [g.c[0] + p * cp - q * sp, g.c[1] + p * sp + q * cp]; // (p, q) -> (x, z)
  // Torre 1: ya en coordenadas de la escena, marco (u, w) de la torre
  const group1 = new THREE.Group();
  group1.visible = false;
  scene.add(group1);
  const a1 = THREE.MathUtils.degToRad(l16.axis), cu = Math.cos(a1), su = Math.sin(a1);
  const at1 = (u, w) => [u * cu - w * su, u * su + w * cu]; // (u, w) -> (x, z)
  const meshes = new Map();
  for (const u of units) {
    const e = 0.15; // sale un poco de los muros para no pelear con ellos
    let pts, y0, y1;
    if (u.t === 1) {
      const r = u.geo;
      pts = [at1(r.u[0] - e, r.w[0] - e), at1(r.u[0] - e, r.w[1] + e), at1(r.u[1] + e, r.w[1] + e), at1(r.u[1] + e, r.w[0] - e)];
      y0 = l16.floors[u.f]; y1 = y0 + l16.height;
    } else {
      const r = g.rects[(u.n % 100) - 1]; // x01 = índice 0 ... x06 = índice 5
      pts = [at(r.p[0] - e, r.q[0] - e), at(r.p[0] - e, r.q[1] + e), at(r.p[1] + e, r.q[1] + e), at(r.p[1] + e, r.q[0] - e)];
      [y0, y1] = levels[TOWER][u.f];
    }
    const geo = new THREE.ExtrudeGeometry(new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z))), { depth: y1 - y0 - 0.1, bevelEnabled: false });
    geo.rotateX(-Math.PI / 2); // (x, y, profundidad) -> (x, profundidad, z)
    geo.translate(0, (u.t === 1 ? 0 : MODEL_MIN_Y) + y0 + 0.05, 0);
    const mat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.visible = false;
    mesh.renderOrder = 3;
    mesh.userData.unit = u;
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: 0xffffff, toneMapped: false }));
    edges.visible = false;
    edges.renderOrder = 4;
    mesh.layers.set(1); edges.layers.set(1); // capa 1: la órbita realista dibuja solo los prismas sobre la foto
    (u.t === 1 ? group1 : group).add(mesh, edges);
    meshes.set(key(u), { u, mesh, edges, mat });
  }

  const shown = (u) => !filter || filter === u.s;
  const enTipo = (u) => (!tipoF || u.tipo === tipoF) && (!habF || u.al === habF);
  function refresh() {
    for (const { u, mesh, edges, mat } of meshes.values()) {
      const isSel = selected === u, isHov = hovered === u;
      const marca = statusMode || tipoF || habF; // estados en la vista, o la tipología / habitaciones marcadas
      const on = marca ? (shown(u) && enTipo(u)) || isSel : isSel || isHov;
      mat.color.setHex(isHov && !marca && !isSel ? 0x7fd0ff : STATUS[u.s].hex);
      mat.opacity = on ? (isSel ? 0.7 : isHov ? 0.8 : marca ? 0.5 : 0.35) : 0;
      mesh.visible = on;
      edges.visible = on && (isSel || marca);
    }
  }

  function showPanel(u) {
    document.body.classList.toggle('dk-sel', !!u); // la ficha ocupa el lugar de la lista en el mismo panel
    if (!u) { panel.hidden = true; return; }
    const row = (k, v) => `<dt>${k}</dt><dd>${v}</dd>`;
    const int = interiorOf(u.t, u.n);
    const hub = u.t === 1 ? hub1(u.n) : u;
    const tipo = u.t === 1 ? (int ? `Tipología ${int.tipologia}` : 'Apartamento') : `Tipo ${u.tipo}`;
    panel.hidden = false;
    panel.innerHTML = `
      <button type="button" id="p-close" class="p-back">‹ Apartamentos</button>
      <div class="p-kind">${almar.torres[u.t].nombre} · Piso ${u.f} · ${tipo}</div>
      <h3 class="p-name">Apartamento ${u.n}</h3>
      <span class="p-st"><span class="dot" style="background:${STATUS[u.s].css}"></span>${u.s}</span>
      <dl>${u.t === 1 ? `
        ${row('Área aprox.', `${fmt(Math.round(u.area))} m²`)}` : `
        ${row('Área privada', `${fmt(u.pa)} m²`)}
        ${row('Terraza', `${fmt(u.te)} m²`)}
        ${row('Área total', `${fmt(u.at)} m²`)}
        ${row('Habitaciones', u.al)}
        ${row('Baños', fmt(u.ba))}`}
        ${row('Vista', almar.torres[u.t].vista)}
      </dl>
      ${hub ? `<img class="p-plan" src="${planUrl(hub)}" data-apto="${key(u)}" alt="Plano del apartamento ${code(u)}" title="Clic para ampliar">` : ''}
      ${int ? '<button type="button" id="p-int" class="p-primary">Ver interior 360°</button>' : ''}`;
    const plan = panel.querySelector('.p-plan');
    if (plan) plan.onclick = (e) => {
      const box = document.createElement('div');
      box.className = 'lightbox';
      box.innerHTML = `<img src="${e.target.src}" data-apto="${e.target.dataset.apto}" alt="${e.target.alt}"><button type="button" class="lightbox-x" aria-label="Cerrar">×</button>`;
      box.onclick = (ev) => { if (ev.target === box || ev.target.closest('.lightbox-x')) box.remove(); }; // fuera del plano o ×
      document.body.appendChild(box);
      zoomable(box.querySelector('img'));
    };
    if (int) document.getElementById('p-int').onclick = () => abrirInterior(u, null);
    document.getElementById('p-close').onclick = () => select(null);
  }

  function select(u) {
    selected = u;
    if (u && u.t !== torre) { torre = u.t; buildList(); } // elegirlo en la escena cambia a la pestaña de su torre
    refresh();
    showPanel(u);
    if (u) {
      const box = new THREE.Box3().setFromObject(meshes.get(key(u)).mesh);
      onPivot?.(box.getCenter(new THREE.Vector3()), u.t, box.min.y, key(u)); // min.y: cota del piso del apartamento
    } else onPivot?.(null);
    listEl.querySelectorAll('[data-k]').forEach((b) => b.classList.toggle('on', !!u && b.dataset.k === key(u)));
    if (u) escribirApto(u.t, u.n); else limpiarApto(); // la ruta en la URL sigue al apartamento elegido
  }
  // interior 360 del apartamento; la URL lleva la toma (#disponibilidad/torre-1/107/sala_cocina)
  let cierraInt = null;
  function abrirInterior(u, toma) {
    const int = interiorOf(u.t, u.n); if (!int) return;
    cierraInt?.();
    cierraInt = openInterior(`${code(u)} · Tipología ${int.tipologia}`, int, {
      toma, clave: key(u), onToma: (id) => escribirApto(u.t, u.n, id), onCerrar: () => { cierraInt = null; escribirApto(u.t, u.n); },
    });
  }

  function buildList() {
    const tip = (u) => (u.t === 1 ? `${u.s} · ~${fmt(Math.round(u.area))} m²` : `${u.s} · Tipo ${u.tipo} · ${fmt(u.at)} m²`);
    const libres = (t) => units.filter((u) => u.t === t && u.s === 'Disponible').length;
    listEl.innerHTML = `<div class="dk-tabs" role="tablist">${[TOWER, 1].map((t) => `
        <button type="button" role="tab" data-torre="${t}" class="${t === torre ? 'on' : ''}" aria-selected="${t === torre}">${almar.torres[t].nombre}</button>`).join('')}</div>
      <p class="dk-sub">Vista al ${almar.torres[torre].vista.toLowerCase()} · ${libres(torre)} disponibles</p>` + [3, 2, 1].map((f) => {
      const us = units.filter((u) => u.t === torre && u.f === f).sort((a, b) => a.n - b.n);
      return `
      <div class="dk-piso"><span>Piso ${f}</span><div class="dk-grid">${us.map((u) => `
        <button type="button" data-k="${key(u)}" class="${selected === u ? 'on' : ''}${enTipo(u) ? '' : ' fuera'}" style="--st:${STATUS[u.s].css}" title="${tip(u)}" ${filter && filter !== u.s ? 'hidden' : ''}>${u.n}</button>`).join('')}</div></div>`;
    }).join('');
    listEl.querySelectorAll('[data-k]').forEach((b) => {
      b.onclick = () => select(units.find((u) => key(u) === b.dataset.k));
    });
    listEl.querySelectorAll('[data-torre]').forEach((b) => {
      b.onclick = () => { torre = Number(b.dataset.torre); buildList(); };
    });
  }

  function buildLegend() {
    const count = {};
    units.forEach((u) => { count[u.s] = (count[u.s] ?? 0) + 1; });
    const habs = [...new Set(units.map((u) => u.al).filter(Boolean))].sort((a, b) => a - b);
    const filaHab = habs.length > 1 ? `<div class="hab-fila"><span>Habitaciones</span>${[null, ...habs].map((h) => `
      <button type="button" data-hab="${h ?? ''}" class="${habF === h ? 'on' : ''}" aria-pressed="${habF === h}">${h ?? 'Todas'}</button>`).join('')}</div>` : '';
    legendEl.innerHTML = filaHab + (tipoF ? `<button type="button" class="mode on" data-tipo title="Quitar la marca de la tipología">Tipo ${tipoF} <span aria-hidden="true">×</span></button>` : '') +
      `<button type="button" class="mode ${statusMode ? 'on' : ''}" data-mode title="Colorear los apartamentos en la vista">Ver en la vista</button>` + Object.keys(STATUS).filter((s) => count[s]).map((s) => `
      <button type="button" data-st="${s}" class="${filter && filter !== s ? 'off' : ''}">
        <span class="dot" style="background:${STATUS[s].css}"></span>${s} <b>${count[s]}</b></button>`).join('');
    legendEl.querySelector('[data-mode]').onclick = () => { statusMode = !statusMode; refresh(); buildLegend(); };
    const qt = legendEl.querySelector('[data-tipo]');
    if (qt) qt.onclick = () => { tipoF = null; buildList(); buildLegend(); refresh(); };
    legendEl.querySelectorAll('[data-hab]').forEach((b) => {
      b.onclick = () => { habF = Number(b.dataset.hab) || null; buildList(); buildLegend(); refresh(); };
    });
    legendEl.querySelectorAll('[data-st]').forEach((b) => {
      b.onclick = () => {
        filter = filter === b.dataset.st ? null : b.dataset.st;
        statusMode = true; // elegir un estado en la leyenda muestra esos apartamentos
        buildList(); buildLegend(); refresh();
      };
    });
  }

  // clic y cursor sobre los prismas (el rayo ignora si se ven o no; con filtro solo cuentan los mostrados)
  const ray = new THREE.Raycaster();
  ray.layers.set(1);
  const ndc = new THREE.Vector2();
  function pick(ev) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const cand = [...meshes.values()].filter((x) => x.u.t !== hiddenT && (!(statusMode || tipoF || habF) || (shown(x.u) && enTipo(x.u)) || selected === x.u));
    const hit = ray.intersectObjects(cand.map((x) => x.mesh), false)[0];
    return hit ? hit.object.userData.unit : null;
  }
  // Inicio es una imagen fija (15-dic-2026, pedido del usuario): sin prismas, sin cursor y sin elegir apartamentos
  const enInicio = () => document.body.classList.contains('sec-inicio');
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { if (active && !enInicio()) down = [e.clientX, e.clientY]; });
  canvas.addEventListener('pointerup', (e) => {
    if (!active || enInicio() || !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return; // arrastrar es girar, no elegir
    const u = pick(e);
    select(u && u === selected ? null : u); // clic en el elegido lo suelta; clic en vacío, también
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!active || e.buttons || enInicio()) return;
    const u = pick(e);
    if (u === hovered) return;
    hovered = u;
    canvas.style.cursor = u ? 'pointer' : '';
    refresh();
  });

  // torre oculta temporalmente porque tapa la torre elegida (los prismas siguen a la torre)
  let hiddenT = null;
  const applyVis = () => { const on = active && !enInicio(); group.visible = on && hiddenT !== TOWER; group1.visible = on && hiddenT !== 1; };
  addEventListener('almar:seccion', () => { // al entrar a Inicio se quitan los prismas y el resaltado del cursor
    if (enInicio()) { down = null; hovered = null; canvas.style.cursor = ''; }
    applyVis();
  });
  return {
    hideTower(t) { hiddenT = t; applyVis(); },
    // restaura desde la URL: elige el apartamento y, si trae toma, abre su interior en ella
    abrir(t, n, toma) {
      const u = units.find((x) => x.t === t && String(x.n) === String(n));
      if (!u) { cierraInt?.(); select(null); return false; }
      if (selected !== u) select(u);
      if (toma && interiorOf(u.t, u.n)) abrirInterior(u, toma); else cierraInt?.();
      return true;
    },
    // marca en la vista y en la lista los apartamentos de una tipología (null la quita); la lista abre en la torre que la tiene
    marcarTipo(t) {
      tipoF = t;
      if (t && !units.some((u) => u.t === torre && u.tipo === t)) torre = units.find((u) => u.tipo === t)?.t ?? torre;
      select(null); buildList(); buildLegend(); refresh();
    },
    // ¿el apartamento está en la vista? (de la Torre 1 el modelo no trae los 108, 208 y 308 de HubSpot)
    tiene: (t, n) => units.some((x) => x.t === t && x.n === n),
    // al volver a Disponibilidad la URL recupera el apartamento que seguía elegido
    escribirRuta() { if (selected) escribirApto(selected.t, selected.n); },
    // ¿hay algún prisma a la vista? (si no, la órbita no necesita dibujar la escena 3D)
    anyVisible: () => active && !enInicio() && [...meshes.values()].some((x) => x.mesh.visible),
    setActive(on) {
      active = on;
      applyVis();
      if (on) { buildList(); buildLegend(); refresh(); }
      else { hovered = null; select(null); canvas.style.cursor = ''; }
    },
    center: () => new THREE.Box3().setFromObject(group).getCenter(new THREE.Vector3()),
  };
}
