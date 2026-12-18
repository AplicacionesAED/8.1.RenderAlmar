import almar from '../data/almar_units.json';
import { leer } from './ruta.js';
import { STATUS } from './units.js';
import { planoPropio } from './planos.js';
import { zoomable } from './zoom.js';

// Presentación comercial: barra lateral flotante con secciones numeradas sobre la escena 3D.
// Cada sección decide qué muestra la escena (órbita realista o modelo 3D) y qué capa de contenido va encima.
// Los textos marcados como provisionales esperan el contenido real de Almar.
const ORB = (a) => `/orbital/ALMAR_ORBITAL_${String(a).padStart(3, '0')}.jpg?v=20261201`;
const SECTIONS = [
  ['inicio', 'Inicio'], ['nosotros', 'Nosotros'], ['ubicacion', 'Ubicación'],
  ['unidades', 'Unidades'], ['disponibilidad', 'Disponibilidad'], ['contacto', 'Contacto'],
];
const fmt = (n) => n.toLocaleString('es-CO', { maximumFractionDigits: 1 });
const range = (vals, unit = '') => {
  const lo = Math.min(...vals), hi = Math.max(...vals);
  return (lo === hi ? fmt(lo) : `${fmt(lo)} – ${fmt(hi)}`) + unit;
};
const planUrl = (u) => planoPropio(u.t, u.n) ?? (/^https?:/.test(u.p) ? u.p : `${almar.planBase}${almar.torres[u.t].carpeta}${u.p}`); // propio (planos.js), o el de HubSpot, que puede venir con la dirección completa

export function createShowcase({ setMode, units }) {
  // Tipologías a partir de las unidades de HubSpot: rangos de áreas, habitaciones y baños por tipo (se calculan aquí,
  // después de que main.js cargó las unidades en vivo)
  const TIPOS = Object.values(almar.unidades.filter((u) => u.tipo).reduce((acc, u) => {
    (acc[u.tipo] ??= { tipo: u.tipo, us: [] }).us.push(u);
    return acc;
  }, {})).sort((a, b) => a.tipo.localeCompare(b.tipo));
  const sb = document.getElementById('sb');
  const nav = sb.querySelector('nav');
  const secs = Object.fromEntries(SECTIONS.map(([id]) => [id, document.getElementById(`sec-${id}`)]));
  let current = null, tipo = TIPOS[0]?.tipo;

  nav.innerHTML = SECTIONS.map(([id, label], i) => `
    <button type="button" data-s="${id}"><span class="n">0${i + 1}</span><span>${label}</span>${id === 'unidades' ? '<span class="chev" aria-hidden="true">›</span>' : ''}</button>
    ${id === 'unidades' ? `<div class="sub" data-sub="unidades">${TIPOS.map((t) => `<button type="button" data-t="${t.tipo}">Tipo ${t.tipo}</button>`).join('')}</div>` : ''}`).join('');
  nav.querySelectorAll('[data-s]').forEach((b) => { b.onclick = () => go(b.dataset.s); });
  nav.querySelectorAll('[data-t]').forEach((b) => { b.onclick = () => { tipo = b.dataset.t; go('unidades'); }; });

  // Panel de apartamentos (lado derecho): × lo esconde y el botón "Apartamentos" lo vuelve a mostrar;
  // en el celular es una hoja que sube desde abajo al tocar su asa
  const listBtn = document.getElementById('list-toggle');
  const setList = (open) => {
    document.body.classList.toggle('list-closed', !open);
    listBtn.setAttribute('aria-expanded', String(open));
  };
  listBtn.onclick = () => setList(true);
  document.getElementById('dk-close').onclick = () => setList(false);
  document.querySelector('#dock .dk-grip').onclick = () => document.body.classList.toggle('dk-open');

  // Abrir y cerrar la barra (en pantallas angostas empieza cerrada)
  const setOpen = (open) => document.body.classList.toggle('sb-closed', !open);
  document.getElementById('sb-close').onclick = () => setOpen(false);
  document.getElementById('sb-open').onclick = () => setOpen(true);
  const narrow = matchMedia('(max-width: 760px)');
  setOpen(!narrow.matches);
  narrow.addEventListener('change', () => setOpen(!narrow.matches));

  // --- Contenido de cada sección
  const stats = {
    area: range(almar.unidades.map((u) => u.at), ' m²'),
    hab: range(almar.unidades.map((u) => u.al)),
    n: almar.unidades.length,
  };
  secs.inicio.innerHTML = `
    <div class="hero">
      <p class="eyebrow">Isla de Barú · Cartagena, Colombia</p>
      <h2>Almar</h2>
      <p class="lead">Apartamentos frente al Caribe <span class="tbd">texto provisional</span></p>
      <button type="button" class="cta" data-go="nosotros">Conoce el proyecto <span aria-hidden="true">→</span></button>
    </div>
    <p class="note">*Render ilustrativo</p>`;
  secs.nosotros.innerHTML = `
    <div class="split">
      <div class="split-img" style="background-image:url('${ORB(264)}')"><p class="note">*Render ilustrativo</p></div>
      <div class="split-text dark">
        <p class="eyebrow">02 — Sobre el proyecto</p>
        <h2>Vivir entre el mar y el bosque.</h2>
        <p>Dos torres de tres pisos en Isla de Barú: la Torre 2 con vista al mar y la Torre 1 con vista al bosque,
        y una tercera torre en proyecto. <span class="tbd">Texto provisional: falta la descripción oficial de Almar.</span></p>
        <dl class="stats">
          <div><dt>${stats.area}</dt><dd>Área total</dd></div>
          <div><dt>${stats.hab}</dt><dd>Habitaciones</dd></div>
          <div><dt>${stats.n}</dt><dd>Unidades</dd></div>
          <div><dt>${TIPOS.length}</dt><dd>Tipologías</dd></div>
        </dl>
      </div>
    </div>`;
  secs.ubicacion.innerHTML = `
    <div class="full-img" style="background-image:url('/showcase/ubicacion_dron.webp')"></div>
    <div class="tabs" role="tablist">
      <button type="button" role="tab" class="on" data-tab="datos">Datos</button>
      <button type="button" role="tab" data-tab="entorno">Beneficios del entorno</button>
    </div>
    <div class="place">
      <h2>Isla de Barú, Cartagena</h2>
      <p data-pane="datos">Bolívar, Colombia · 10°09′ N, 75°40′ O · a 0,8 km del Parque Nacional Natural Corales del Rosario</p>
      <p data-pane="entorno" hidden><span class="tbd">Provisional: playas, distancias a Cartagena y servicios cercanos.</span></p>
    </div>
    <p class="note">Foto del lote, abril de 2026</p>`;
  secs.ubicacion.querySelectorAll('[data-tab]').forEach((b) => {
    b.onclick = () => {
      secs.ubicacion.querySelectorAll('[data-tab]').forEach((x) => x.classList.toggle('on', x === b));
      secs.ubicacion.querySelectorAll('[data-pane]').forEach((p) => { p.hidden = p.dataset.pane !== b.dataset.tab; });
    };
  });
  secs.contacto.innerHTML = `
    <div class="split">
      <div class="split-text dark contact-left" style="--bg:url('${ORB(315)}')">
        <p class="eyebrow">06 — Contacto</p>
        <h2>Hablemos sobre tu próximo hogar.</h2>
        <p>Solicita información detallada del proyecto. <span class="tbd">Datos de contacto provisionales.</span></p>
        <dl class="contact-data"><dt>Correo</dt><dd>—</dd><dt>Sala de ventas</dt><dd>—</dd></dl>
      </div>
      <form class="split-text form" id="contact-form" novalidate>
        <h3>Solicita información</h3>
        <div class="row2">
          <label>Nombre<input name="nombre" autocomplete="given-name" required></label>
          <label>Apellidos<input name="apellidos" autocomplete="family-name"></label>
        </div>
        <div class="row2">
          <label>Correo<input name="correo" type="email" autocomplete="email" required></label>
          <label>Teléfono<input name="telefono" type="tel" autocomplete="tel"></label>
        </div>
        <label>Mensaje<textarea name="mensaje" rows="3" placeholder="Cuéntanos qué buscas"></textarea></label>
        <button type="submit" class="cta solid">Enviar mensaje</button>
        <p class="form-msg" role="status"></p>
      </form>
    </div>`;
  const form = document.getElementById('contact-form');
  form.onsubmit = (e) => {
    e.preventDefault();
    form.querySelector('.form-msg').textContent = 'El envío aún no está configurado: falta definir a dónde llegan las solicitudes.';
  };

  function renderUnidades() {
    const t = TIPOS.find((x) => x.tipo === tipo) ?? TIPOS[0];
    const u0 = t.us.find((u) => planoPropio(u.t, u.n)) ?? t.us.find((u) => u.t === 2) ?? t.us[0]; // primero el plano propio
    const torres = [...new Set(t.us.map((u) => almar.torres[u.t].nombre))].join(' y ');
    secs.unidades.innerHTML = `
      <div class="units-plan">
        <p class="eyebrow">04 — Tipología · Tipo ${t.tipo}</p>
        <img src="${planUrl(u0)}" data-apto="${u0.t}-${u0.n}" alt="Plano del apartamento ${u0.n}, tipo ${t.tipo}">
        <p class="note">*Plano ilustrativo · apartamento ${u0.n} de la ${almar.torres[u0.t].nombre}</p>
      </div>
      <aside class="units-card">
        <p class="eyebrow">04 — Tipología</p>
        <h2>Tipo ${t.tipo}</h2>
        <p class="sub-line">${range(t.us.map((u) => u.al))} habitaciones · ${range(t.us.map((u) => u.ba))} baños</p>
        <dl class="stats">
          <div><dt>${range(t.us.map((u) => u.pa), ' m²')}</dt><dd>Área privada</dd></div>
          <div><dt>${range(t.us.map((u) => u.te), ' m²')}</dt><dd>Terraza</dd></div>
          <div><dt>${range(t.us.map((u) => u.at), ' m²')}</dt><dd>Área total</dd></div>
          <div><dt>${t.us.length}</dt><dd>Unidades · ${torres}</dd></div>
        </dl>
        <div class="units-aptos">${[2, 1].filter((tt) => t.us.some((u) => u.t === tt)).map((tt) => `
          <p>${almar.torres[tt].nombre} · vista al ${almar.torres[tt].vista.toLowerCase()}</p>
          <div>${t.us.filter((u) => u.t === tt).sort((a, b) => a.n - b.n).map((u) => `<button type="button" data-apto="${tt}-${u.n}"
            title="${u.s}" style="--st:${STATUS[u.s]?.css ?? '#8a94a0'}"${units?.tiene(tt, u.n) ? '' : ' disabled'}>${u.n}</button>`).join('')}</div>`).join('')}
        </div>
        <p class="price">Precio desde <span class="tbd">pendiente</span></p>
        <button type="button" class="cta solid" data-ask="${t.tipo}">Solicitar información</button>
        <button type="button" class="cta ghost" data-ver-tipo="${t.tipo}">Ver disponibilidad</button>
      </aside>`;
    zoomable(secs.unidades.querySelector('.units-plan img'));
    secs.unidades.querySelector('.zoom-caja').insertAdjacentHTML('beforeend', '<span class="zoom-pista">Rueda o doble clic: acercar · arrastrar: mover</span>');
    secs.unidades.querySelector('[data-ask]').onclick = () => {
      form.mensaje.value = `Me interesa la tipología ${t.tipo}.`;
      go('contacto');
    };
    secs.unidades.querySelectorAll('[data-go]').forEach((b) => { b.onclick = () => go(b.dataset.go); });
    // "Ver disponibilidad": Disponibilidad con los apartamentos de esta tipología marcados
    secs.unidades.querySelector('[data-ver-tipo]').onclick = () => { go('disponibilidad'); units?.marcarTipo(t.tipo); };
    // cada apartamento del tipo lleva a Disponibilidad con ese apartamento elegido
    secs.unidades.querySelectorAll('[data-apto]').forEach((b) => {
      b.onclick = () => { const [tt, n] = b.dataset.apto.split('-'); go('disponibilidad'); units?.abrir(Number(tt), n); };
    });
    nav.querySelectorAll('[data-t]').forEach((b) => b.classList.toggle('on', b.dataset.t === t.tipo));
  }

  document.querySelectorAll('.sec [data-go]').forEach((b) => { b.onclick = () => go(b.dataset.go); });
  document.getElementById('legal').onclick = () => document.getElementById('legal-dlg').showModal();

  function go(id) {
    if (!secs[id]) id = 'inicio';
    const antes = current;
    current = id;
    for (const [k, el] of Object.entries(secs)) el.classList.toggle('on', k === id);
    SECTIONS.forEach(([k]) => document.body.classList.toggle(`sec-${k}`, k === id));
    nav.querySelectorAll('[data-s]').forEach((b) => b.classList.toggle('on', b.dataset.s === id));
    nav.querySelector('[data-sub="unidades"]').classList.toggle('open', id === 'unidades');
    if (id === 'unidades') renderUnidades();
    setMode('real'); // escena: siempre la órbita realista de fondo
    if (id === 'disponibilidad') dispatchEvent(new Event('almar:disponibilidad')); // aviso de giro de la órbita
    dispatchEvent(new Event('almar:seccion')); // la órbita fija su toma en Inicio
    if (leer().seccion !== id) history.replaceState(null, '', `#${id}`); // la ruta de un apartamento ya trae su sección
    if (id === 'disponibilidad') units?.escribirRuta();
    // en Disponibilidad la vista necesita espacio: el menú se recoge en el botón ☰ y vuelve al salir (en pantallas anchas)
    if (narrow.matches || id === 'disponibilidad') setOpen(false); else if (antes === 'disponibilidad' || antes === null) setOpen(true);
  }
  // ruta del apartamento en la URL: al cargar, o si se edita el enlace, se vuelve a ese apartamento (y a su interior)
  const restaurar = () => { const r = leer(); if (r.seccion === 'disponibilidad' && r.torre) units?.abrir(r.torre, r.apto, r.toma); };
  addEventListener('hashchange', () => { const r = leer(); if (r.seccion !== current) go(r.seccion); restaurar(); });
  go(leer().seccion || 'inicio');
  restaurar();
  return { go };
}
