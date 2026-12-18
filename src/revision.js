// Modo revisión (18-dic-2026): quien entra con un enlace personal (/?rev=<clave>, lo crea un gestor en /revision/) ve una
// barra para dejar observaciones sobre un punto del interior 360 o de un plano, los pines de todas las observaciones y un
// panel con la lista, el detalle, las respuestas y (gestores) el cambio de estado. El público general no ve nada de esto:
// sin la cookie de revisión /api/revision/yo responde 401 y este módulo no hace nada. API: revision-api.js.

import { interiorAbierto } from './interior.js';

const API = '/api/revision';
const CATEGORIAS = { render: 'Render / imagen', geometria: 'Geometría / medidas', acabado: 'Acabado / material', dato: 'Dato comercial', texto: 'Texto', otro: 'Otro' };
const PRIORIDADES = { baja: 'Baja', media: 'Media', alta: 'Alta' };
const ESTADOS = { abierta: 'Abierta', en_revision: 'En revisión', resuelta: 'Resuelta', descartada: 'Descartada' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fecha = (iso) => new Date(iso).toLocaleString('es-CO', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const pedir = async (ruta, opc = {}) => {
  const r = await fetch(API + ruta, { ...opc, headers: opc.body ? { 'Content-Type': 'application/json' } : undefined, body: opc.body && JSON.stringify(opc.body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `Error ${r.status}`);
  return d;
};
// clave del plano: la ruta de la imagen (propia) o su dirección completa (HubSpot)
const planoDe = (img) => { const u = new URL(img.currentSrc || img.src, location.href); return u.origin === location.origin ? u.pathname : u.href; };
const version = () => (document.querySelector('script[type="module"][src]')?.src.split('/').pop() ?? 'dev');

// exterior: API de la órbita (orbital.js, revision) para los pines sobre la vista exterior
export async function iniciarRevision({ exterior = null } = {}) {
  // entrada con el enlace: la clave pasa a la cookie y sale de la dirección
  const q = new URLSearchParams(location.search), token = q.get('rev');
  if (token) {
    q.delete('rev');
    history.replaceState(null, '', location.pathname + (q.size ? `?${q}` : '') + location.hash);
    try {
      const r = await pedir('/entrar', { method: 'POST', body: { token } });
      if (r.registro) await registro(token, r.grupo); // enlace general: la persona escribe su nombre
    } catch (e) { aviso(e.message); }
  }
  let yo;
  try { yo = await pedir('/yo'); } catch { return; } // sin acceso de revisión: la página sigue como siempre
  const gestor = yo.rol === 'gestor';
  document.body.classList.add('revision');

  let lista = [], interior = null, pendiente = null, detalle = null;
  let filtro = { estado: 'activas', aqui: false };

  // --- barra
  const barra = document.createElement('div');
  barra.id = 'rev-barra';
  barra.innerHTML = `<span class="rev-quien" title="${esc(yo.empresa || '')}"><i></i>Revisión · ${esc(yo.nombre)}</span>
    <button type="button" data-a="nueva">+ Observación</button>
    <button type="button" data-a="lista">Lista <b>0</b></button>`;
  document.body.append(barra);
  barra.querySelector('[data-a="nueva"]').onclick = () => colocar(true);
  barra.querySelector('[data-a="lista"]').onclick = () => abrirPanel();

  // --- capa para elegir el punto
  const mira = document.createElement('div');
  mira.id = 'rev-mira';
  mira.hidden = true;
  mira.innerHTML = '<p>Haz clic sobre el punto: vista exterior, interior 360 o plano · <kbd>Esc</kbd> cancela</p>';
  document.body.append(mira);
  function colocar(on) {
    mira.hidden = !on;
    barra.querySelector('[data-a="nueva"]').classList.toggle('on', on);
  }
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && !mira.hidden) { colocar(false); e.stopPropagation(); } }, true);
  // lo de revisión no cuenta como destino (pines, barra, panel, formularios)
  const PROPIO = '#rev-mira, #rev-barra, #rev-panel, .rev-capa, #rev-form, .rev-visor, .rev-pin, .rev-aviso';
  mira.addEventListener('click', async (e) => {
    const bajo = document.elementsFromPoint(e.clientX, e.clientY).filter((x) => !x.closest(PROPIO));
    colocar(false);
    const tope = bajo[0]; // lo que se ve en ese punto: decide dónde queda la observación
    if (!tope) return;
    if (tope.matches('.int360 canvas') && interior) {
      const pos = interior.direccion(e.clientX, e.clientY);
      if (!pos) return aviso('El interior aún está cargando; intenta de nuevo');
      const [t, n] = (interior.clave || '').split('-').map(Number);
      const marca = ponerMarca(e.clientX, e.clientY);
      const captura = await capturar(interior);
      return formulario({ vista: 'interior', torre: t || null, apto: n || null, toma: interior.toma(), pos, captura }, marca);
    }
    const img = tope.matches('.zoom-caja img') ? tope : null;
    if (img) {
      const r = img.getBoundingClientRect();
      const pos = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
      if (pos.x < 0 || pos.x > 1 || pos.y < 0 || pos.y > 1) return aviso('Ese punto queda fuera del plano');
      const [t, n] = (img.dataset.apto || '').split('-').map(Number);
      return formulario({ vista: 'plano', torre: t || null, apto: n || null, plano: planoDe(img), pos }, ponerMarca(e.clientX, e.clientY));
    }
    if (exterior?.activo() && (tope.id === 'c' || tope.id === 'orbimg')) {
      // sobre el modelo: punto 3D que sigue al girar; sobre cielo, mar o bosque lejano: punto de la pantalla en esa toma
      const p = exterior.punto(e.clientX, e.clientY), r = document.getElementById('c').getBoundingClientRect();
      const pos = p ? { x: p[0], y: p[1], z: p[2], angulo: exterior.angulo() }
        : { u: (e.clientX - r.left) / r.width, v: (e.clientY - r.top) / r.height, angulo: exterior.angulo() };
      const marca = ponerMarca(e.clientX, e.clientY);
      const captura = await reducir(exterior.captura());
      return formulario({ vista: 'exterior', pos, captura }, marca);
    }
    // cualquier otra parte de la página (menú, secciones, fichas, botones, textos, fotos): el pin va sobre ese elemento
    // el ancla es el elemento con sentido más cercano (botón, enlace, título, foto…), no un trozo de texto dentro de él
    const ancla = tope.closest('button, a, label, h1, h2, h3, h4, li, dt, dd, figure, img, p') || tope;
    const r = ancla.getBoundingClientRect();
    const pos = { sel: selectorDe(ancla), x: r.width ? (e.clientX - r.left) / r.width : 0, y: r.height ? (e.clientY - r.top) / r.height : 0,
      sec: seccion(), ruta: location.hash || '#inicio', txt: textoDe(ancla) };
    const marca = ponerMarca(e.clientX, e.clientY);
    aviso('Tomando captura…');
    return formulario({ vista: 'pagina', pos, captura: await capturaPagina() }, marca);
  });
  // captura de lo que se ve en la página (sin lo de revisión); la librería se descarga solo aquí, en modo revisión
  async function capturaPagina() {
    try {
      const { domToJpeg } = await import('modern-screenshot');
      return await domToJpeg(document.documentElement, {
        // timeout: espera por cada imagen o fuente; con 8 s una que no responde demoraba la captura ~9 s, con 0,6 s tarda ~1,6 s
        width: innerWidth, height: innerHeight, scale: Math.min(1, 1280 / innerWidth), quality: 0.78, timeout: 600,
        backgroundColor: '#001f28', filter: (n) => !(n instanceof Element && n.closest(PROPIO)),
      });
    } catch { return null; }
  }
  const ponerMarca = (x, y) => {
    const m = Object.assign(document.createElement('div'), { className: 'rev-pin nuevo' });
    m.style.left = `${x}px`; m.style.top = `${y}px`; m.style.position = 'fixed';
    document.body.append(m); return m;
  };
  // captura reducida (1280 px de ancho como máximo) de lo que se ve en el interior
  const capturar = async (api) => reducir(await api.captura());
  async function reducir(url) {
    try {
      const im = new Image(); im.src = url; await im.decode();
      const k = Math.min(1, 1280 / im.width), c = document.createElement('canvas');
      c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.78);
    } catch { return null; }
  }

  // --- formulario de una observación nueva
  function formulario(datos, marca) {
    const f = document.createElement('form');
    f.id = 'rev-form';
    f.innerHTML = `<p class="rev-eyebrow">Nueva observación · ${esc(contexto(datos))}</p>
      <textarea name="texto" rows="4" maxlength="2000" required placeholder="¿Qué hay que revisar o mejorar en este punto?"></textarea>
      <div class="rev-fila"><label>Categoría<select name="categoria">${Object.entries(CATEGORIAS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
        <fieldset><legend>Prioridad</legend>${Object.entries(PRIORIDADES).map(([k, v]) => `<label class="rev-chip"><input type="radio" name="prioridad" value="${k}"${k === 'media' ? ' checked' : ''}>${v}</label>`).join('')}</fieldset></div>
      ${datos.captura ? '<p class="rev-nota">Se adjunta una captura de lo que se ve.</p>' : ''}
      <div class="rev-acciones"><button type="button" data-a="no">Cancelar</button><button type="submit" class="rev-si">Guardar</button></div>
      <p class="rev-error" role="alert"></p>`;
    document.body.append(f);
    f.texto.focus();
    const cerrar = () => { f.remove(); marca?.remove(); };
    f.querySelector('[data-a="no"]').onclick = cerrar;
    f.addEventListener('keydown', (e) => { if (e.key === 'Escape') { cerrar(); e.stopPropagation(); } });
    f.onsubmit = async (e) => {
      e.preventDefault();
      const b = f.querySelector('.rev-si'); b.disabled = true;
      try {
        const o = await pedir('/observaciones', { method: 'POST', body: {
          ...datos, texto: f.texto.value, categoria: f.categoria.value, prioridad: f.prioridad.value,
          version: version(), pagina: location.pathname + location.hash, pantalla: `${innerWidth}x${innerHeight}`,
        } });
        cerrar(); lista.unshift(o); pintarTodo(); aviso(`Observación #${o.id} guardada`);
      } catch (err) { f.querySelector('.rev-error').textContent = err.message; b.disabled = false; }
    };
  }
  const contexto = (o) => {
    const apto = o.apto ? `Torre ${o.torre} · ${o.apto}` : '';
    if (o.vista === 'exterior') return `vista exterior · ${o.pos.angulo}°${o.pos.u !== undefined ? ' · fondo' : ''}`;
    if (o.vista === 'pagina') return [NOMBRE_SEC[o.pos.sec] || o.pos.sec || 'página', o.pos.txt ? `«${o.pos.txt}»` : ''].filter(Boolean).join(' · ');
    if (o.vista === 'interior') return [apto, o.toma ? `interior: ${o.toma.replace(/_/g, ' ')}` : 'interior'].filter(Boolean).join(' · ');
    return [apto, 'plano'].filter(Boolean).join(' · ');
  };

  // --- pines
  const visibles = (o) => filtro.estado === 'todas' || (filtro.estado === 'activas' ? ['abierta', 'en_revision'].includes(o.estado) : o.estado === filtro.estado);
  const pin = (o) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = `rev-pin e-${o.estado}`; b.textContent = o.id; b.dataset.id = o.id;
    b.title = `#${o.id} · ${o.texto.slice(0, 80)}`;
    b.onclick = (e) => { e.stopPropagation(); abrirPanel(o.id); };
    b.onpointerdown = (e) => e.stopPropagation(); // que el plano no lo tome como arrastre
    return b;
  };
  function pinesInterior() {
    if (!interior) return;
    let capa = interior.box.querySelector('.rev-capa');
    if (!capa) { capa = Object.assign(document.createElement('div'), { className: 'rev-capa' }); interior.box.append(capa); }
    const toma = interior.toma(), aqui = lista.filter((o) => o.vista === 'interior' && `${o.torre}-${o.apto}` === interior.clave && o.toma === toma && visibles(o));
    if (capa.dataset.firma !== aqui.map((o) => o.id + o.estado).join()) {
      capa.replaceChildren(...aqui.map(pin)); capa.dataset.firma = aqui.map((o) => o.id + o.estado).join();
    }
    capa.querySelectorAll('.rev-pin').forEach((b) => {
      const o = aqui.find((x) => x.id === Number(b.dataset.id)), p = interior.proyectar(o.pos.yaw, o.pos.pitch);
      b.style.display = p ? '' : 'none';
      if (p) { b.style.left = `${p[0]}px`; b.style.top = `${p[1]}px`; }
    });
  }
  function pinesPlano(caja) {
    const img = caja.querySelector('img'); if (!img) return;
    let capa = caja.querySelector('.rev-capa');
    if (!capa) {
      capa = Object.assign(document.createElement('div'), { className: 'rev-capa' }); caja.append(capa);
      caja.addEventListener('zoom:pintar', () => pinesPlano(caja));
    }
    const clave = planoDe(img), aqui = lista.filter((o) => o.vista === 'plano' && o.plano === clave && visibles(o));
    if (capa.dataset.firma !== aqui.map((o) => o.id + o.estado).join()) {
      capa.replaceChildren(...aqui.map(pin)); capa.dataset.firma = aqui.map((o) => o.id + o.estado).join();
    }
    const rc = caja.getBoundingClientRect(), ri = img.getBoundingClientRect();
    capa.querySelectorAll('.rev-pin').forEach((b) => {
      const o = aqui.find((x) => x.id === Number(b.dataset.id));
      const x = ri.left - rc.left + o.pos.x * ri.width, y = ri.top - rc.top + o.pos.y * ri.height;
      b.style.display = x < 0 || y < 0 || x > rc.width || y > rc.height ? 'none' : '';
      b.style.left = `${x}px`; b.style.top = `${y}px`;
    });
  }
  // exterior: capa fija sobre la órbita; la oclusión (¿lo tapa el modelo?) se guarda por pin y toma
  const capaExt = Object.assign(document.createElement('div'), { id: 'rev-capa-ext', className: 'rev-capa' });
  document.body.append(capaExt);
  const tapado = new Map();
  function pinesExterior() {
    if (!exterior) return;
    const on = exterior.activo(), ang = exterior.angulo();
    const aqui = on ? lista.filter((o) => o.vista === 'exterior' && visibles(o)) : [];
    const firma = aqui.map((o) => o.id + o.estado).join();
    if (capaExt.dataset.firma !== firma) { capaExt.replaceChildren(...aqui.map(pin)); capaExt.dataset.firma = firma; }
    const rc = document.getElementById('c').getBoundingClientRect();
    capaExt.querySelectorAll('.rev-pin').forEach((b) => {
      const o = aqui.find((x) => x.id === Number(b.dataset.id));
      if (o.pos.u !== undefined) { // punto de la pantalla: solo en su toma
        const ver = o.pos.angulo === ang;
        b.style.display = ver ? '' : 'none';
        if (ver) { b.style.left = `${rc.left + o.pos.u * rc.width}px`; b.style.top = `${rc.top + o.pos.v * rc.height}px`; }
        return;
      }
      const p = [o.pos.x, o.pos.y, o.pos.z], k = `${o.id}|${ang}`;
      if (!tapado.has(k)) tapado.set(k, !exterior.visible(p));
      const s = tapado.get(k) ? null : exterior.proyectar(p);
      b.style.display = s ? '' : 'none';
      if (s) { b.style.left = `${s[0]}px`; b.style.top = `${s[1]}px`; }
    });
  }
  if (exterior) {
    exterior.alDibujar = pinesExterior;
    addEventListener('almar:seccion', pinesExterior);
    addEventListener('resize', pinesExterior);
  }

  // página: el pin sigue a su elemento (desplazamientos, paneles que se abren o cierran, cambios de sección); se oculta si el
  // elemento no está o algo lo tapa en ese punto
  const capaPag = Object.assign(document.createElement('div'), { id: 'rev-capa-pag', className: 'rev-capa' });
  document.body.append(capaPag);
  function pinesPagina() {
    const aqui = lista.filter((o) => o.vista === 'pagina' && visibles(o));
    const firma = aqui.map((o) => o.id + o.estado).join();
    if (capaPag.dataset.firma !== firma) { capaPag.replaceChildren(...aqui.map(pin)); capaPag.dataset.firma = firma; }
    capaPag.querySelectorAll('.rev-pin').forEach((b) => {
      const o = aqui.find((x) => x.id === Number(b.dataset.id)), s = dondePagina(o);
      b.style.display = s ? '' : 'none';
      if (s) { b.style.left = `${s[0]}px`; b.style.top = `${s[1]}px`; }
    });
  }
  function dondePagina(o) {
    let el; try { el = document.querySelector(o.pos.sel); } catch { return null; }
    if (!el || (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))) return null;
    if (o.pos.txt && textoDe(el) !== o.pos.txt) return null; // el elemento ya muestra otra cosa (otra tipología, otro dato)
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return null;
    const x = r.left + o.pos.x * r.width, y = r.top + o.pos.y * r.height;
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return null;
    const enc = document.elementsFromPoint(x, y).find((z) => !z.closest(PROPIO)); // lo que se ve ahí
    return enc && (el === enc || el.contains(enc) || enc.contains(el)) ? [x, y] : null;
  }
  setInterval(() => { if (!document.hidden && lista.some((o) => o.vista === 'pagina')) pinesPagina(); }, 150);
  addEventListener('scroll', pinesPagina, { capture: true, passive: true });
  addEventListener('resize', pinesPagina);

  function pintarTodo() {
    const activas = lista.filter((o) => ['abierta', 'en_revision'].includes(o.estado)).length;
    barra.querySelector('[data-a="lista"] b').textContent = activas;
    pinesInterior();
    pinesExterior();
    pinesPagina();
    document.querySelectorAll('.zoom-caja').forEach(pinesPlano);
    if (!panel.hidden && !detalle) pintarLista();
  }
  // planos que aparecen después (lightbox, cambio de tipología): se les ponen sus pines
  new MutationObserver(() => document.querySelectorAll('.zoom-caja').forEach((c) => { if (!c.querySelector('.rev-capa')) pinesPlano(c); }))
    .observe(document.body, { childList: true, subtree: true });
  addEventListener('resize', () => document.querySelectorAll('.zoom-caja').forEach(pinesPlano));

  const conectar = (api) => {
    interior = api;
    interior.alDibujar = () => {
      if (pendiente && pendiente.clave === interior.clave && pendiente.toma === interior.toma()) {
        const p = pendiente; pendiente = null; interior.mirar(p.pos.yaw, p.pos.pitch);
      }
      pinesInterior();
    };
  };
  addEventListener('almar:interior', (e) => conectar(e.detail));
  addEventListener('almar:interior-cerrado', (e) => { if (interior === e.detail) interior = null; });

  // --- panel: lista y detalle
  const panel = document.createElement('aside');
  panel.id = 'rev-panel'; panel.hidden = true; panel.setAttribute('aria-label', 'Observaciones');
  document.body.append(panel);
  async function recargar() { try { lista = await pedir('/observaciones'); pintarTodo(); } catch (e) { aviso(e.message); } }
  function abrirPanel(id) {
    panel.hidden = false;
    if (id) verDetalle(id); else { detalle = null; pintarLista(); recargar(); }
  }
  const enEstaVista = (o) => {
    if (o.vista === 'pagina') return !!dondePagina(o);
    if (o.vista === 'exterior') return !!exterior?.activo();
    if (o.vista === 'interior') return !!interior && `${o.torre}-${o.apto}` === interior.clave && o.toma === interior.toma();
    return [...document.querySelectorAll('.zoom-caja img')].some((i) => planoDe(i) === o.plano);
  };
  function pintarLista() {
    const ls = lista.filter((o) => visibles(o) && (!filtro.aqui || enEstaVista(o)));
    panel.innerHTML = `<header><div><p class="rev-eyebrow">Revisión</p><h2>Observaciones</h2></div><button type="button" class="rev-x" aria-label="Cerrar">×</button></header>
      <div class="rev-filtros"><select data-f="estado" aria-label="Estado">
        <option value="activas">Abiertas y en revisión</option><option value="todas">Todas</option>
        ${Object.entries(ESTADOS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
        <label class="rev-chip"><input type="checkbox" data-f="aqui"${filtro.aqui ? ' checked' : ''}>Solo lo que veo</label></div>
      <ol class="rev-lista">${ls.map((o) => `<li><button type="button" data-id="${o.id}">
        <span class="rev-top"><b>#${o.id}</b><span class="rev-estado e-${o.estado}">${ESTADOS[o.estado]}</span><span class="rev-prio p-${o.prioridad}">${PRIORIDADES[o.prioridad]}</span></span>
        <span class="rev-txt">${esc(o.texto)}</span>
        <span class="rev-meta">${esc(o.autor)}${o.empresa ? ` · ${esc(o.empresa)}` : ''} · ${fecha(o.creado)}<br>${esc(contexto(o))}${o.respuestas ? ` · ${o.respuestas} respuesta${o.respuestas > 1 ? 's' : ''}` : ''}</span>
      </button></li>`).join('') || '<li class="rev-vacio">No hay observaciones con este filtro.</li>'}</ol>
      ${gestor ? `<p class="rev-pie"><a class="rev-exportar" href="${API}/exportar.xlsx?estado=${filtro.estado}" download>Exportar a Excel</a>
        <a class="rev-admin" href="/revision/" target="_blank" rel="noopener">Enlaces de revisores ›</a></p>` : ''}`;
    panel.querySelector('[data-f="estado"]').value = filtro.estado;
    panel.querySelector('[data-f="estado"]').onchange = (e) => { filtro.estado = e.target.value; pintarTodo(); pintarLista(); };
    panel.querySelector('[data-f="aqui"]').onchange = (e) => { filtro.aqui = e.target.checked; pintarLista(); };
    panel.querySelector('.rev-x').onclick = () => { panel.hidden = true; };
    panel.querySelectorAll('[data-id]').forEach((b) => { b.onclick = () => verDetalle(Number(b.dataset.id)); });
  }
  async function verDetalle(id) {
    detalle = id;
    panel.innerHTML = '<p class="rev-cargando">Cargando…</p>';
    let o;
    try { o = await pedir(`/observaciones/${id}`); } catch (e) { panel.innerHTML = `<p class="rev-error">${esc(e.message)}</p>`; return; }
    if (detalle !== id) return;
    panel.innerHTML = `<header><button type="button" class="rev-volver">‹ Observaciones</button><button type="button" class="rev-x" aria-label="Cerrar">×</button></header>
      <p class="rev-eyebrow">#${o.id} · ${esc(contexto(o))}</p>
      <p class="rev-top"><span class="rev-estado e-${o.estado}">${ESTADOS[o.estado]}</span><span class="rev-prio p-${o.prioridad}">${PRIORIDADES[o.prioridad]}</span><span class="rev-cat">${CATEGORIAS[o.categoria]}</span></p>
      <p class="rev-cuerpo">${esc(o.texto)}</p>
      <p class="rev-meta">${esc(o.autor)}${o.empresa ? ` · ${esc(o.empresa)}` : ''} · ${fecha(o.creado)}</p>
      ${o.captura ? `<button type="button" class="rev-captura" title="Ver en grande"><img src="${API}/observaciones/${o.id}/captura" alt="Captura de la observación #${o.id}"></button>` : ''}
      <button type="button" class="rev-ir">Ir al punto</button>
      <ol class="rev-hist">${o.historial.map((h) => `<li><p class="rev-meta">${esc(h.autor)} · ${fecha(h.creado)}${h.estado ? ` · cambió a <b>${ESTADOS[h.estado]}</b>` : ''}</p>${h.texto ? `<p>${esc(h.texto)}</p>` : ''}</li>`).join('')}</ol>
      <form class="rev-resp"><textarea name="texto" rows="3" maxlength="2000" placeholder="Responder"></textarea>
        ${gestor ? `<label>Estado<select name="estado">${Object.entries(ESTADOS).map(([k, v]) => `<option value="${k}"${k === o.estado ? ' selected' : ''}>${v}</option>`).join('')}</select></label>` : ''}
        <button type="submit" class="rev-si">${gestor ? 'Guardar' : 'Responder'}</button><p class="rev-error" role="alert"></p></form>`;
    panel.querySelector('.rev-x').onclick = () => { panel.hidden = true; detalle = null; };
    panel.querySelector('.rev-volver').onclick = () => { detalle = null; pintarLista(); };
    panel.querySelector('.rev-ir').onclick = () => irA(o);
    const cap = panel.querySelector('.rev-captura');
    if (cap) cap.onclick = () => verCaptura(cap.querySelector('img'));
    const f = panel.querySelector('.rev-resp');
    f.onsubmit = async (e) => {
      e.preventDefault();
      try {
        await pedir(`/observaciones/${o.id}/respuestas`, { method: 'POST', body: { texto: f.texto.value, estado: f.estado?.value } });
        await recargar(); verDetalle(o.id);
      } catch (err) { f.querySelector('.rev-error').textContent = err.message; }
    };
  }
  // lleva al punto: el interior 360 en su toma mirando al pin, o el plano del apartamento ampliado
  function irA(o) {
    if (o.vista === 'pagina') { // vuelve a la sección (y apartamento o interior) donde se dejó y trae el elemento a la vista
      if (location.hash !== o.pos.ruta) location.hash = o.pos.ruta;
      setTimeout(() => { try { document.querySelector(o.pos.sel)?.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch {} }, 500);
      return;
    }
    if (o.vista === 'exterior') {
      if (!exterior) return;
      if (!exterior.activo()) { interior && document.querySelector('.int360 .int-x')?.click(); location.hash = '#disponibilidad'; }
      setTimeout(() => exterior.irA(o.pos.angulo), 300); // la sección abre la órbita; luego se gira a la toma del pin
      return;
    }
    if (o.vista === 'interior') {
      const clave = `${o.torre}-${o.apto}`;
      if (interior && interior.clave === clave) {
        if (interior.toma() === o.toma) interior.mirar(o.pos.yaw, o.pos.pitch);
        else { pendiente = { clave, toma: o.toma, pos: o.pos }; interior.ir(o.toma); }
      } else { pendiente = { clave, toma: o.toma, pos: o.pos }; location.hash = `#disponibilidad/torre-${o.torre}/${o.apto}/${o.toma}`; }
      return;
    }
    const caja = [...document.querySelectorAll('.zoom-caja img')].find((i) => planoDe(i) === o.plano);
    if (caja) { caja.scrollIntoView({ block: 'center' }); return; }
    if (o.apto) {
      location.hash = `#disponibilidad/torre-${o.torre}/${o.apto}`;
      setTimeout(() => document.querySelector('#panel .p-plan')?.click(), 400); // abre el plano ampliado, donde están los pines
    } else aviso('Este plano no está a la vista');
  }

  if (interiorAbierto()) conectar(interiorAbierto()); // abierto desde la dirección antes de que cargara este módulo
  setInterval(() => { if (!document.hidden) recargar(); }, 120e3);
  recargar();
}

// enlace general: antes de entrar la persona escribe su nombre y empresa; sus observaciones quedan a ese nombre
function registro(token, grupo) {
  return new Promise((listo) => {
    const f = document.createElement('form');
    f.id = 'rev-form'; f.className = 'rev-registro';
    f.innerHTML = `<h2>Revisión de Almar</h2>
      <p class="rev-nota">Entraste con el enlace «${esc(grupo)}». Escribe tu nombre para que tus observaciones queden a tu nombre.</p>
      <div class="rev-fila"><label>Nombre<input name="nombre" maxlength="120" autocomplete="name" required></label>
        <label>Empresa<input name="empresa" maxlength="120" autocomplete="organization"></label></div>
      <div class="rev-acciones"><button type="button" data-a="no">Ahora no</button><button type="submit" class="rev-si">Entrar</button></div>
      <p class="rev-error" role="alert"></p>`;
    document.body.append(f);
    f.nombre.focus();
    f.querySelector('[data-a="no"]').onclick = () => { f.remove(); listo(); };
    f.onsubmit = async (e) => {
      e.preventDefault();
      try {
        await pedir('/entrar', { method: 'POST', body: { token, nombre: f.nombre.value, empresa: f.empresa.value } });
        f.remove(); listo();
      } catch (err) { f.querySelector('.rev-error').textContent = err.message; }
    };
  });
}

// --- ancla de una observación sobre la página: ruta CSS del elemento (desde el ancestro más cercano con id)
function selectorDe(el) {
  const partes = [];
  for (let n = el; n && n.nodeType === 1 && n !== document.documentElement; n = n.parentElement) {
    if (n.id && !n.id.startsWith('rev-')) { partes.unshift(`#${CSS.escape(n.id)}`); return partes.join(' > '); }
    if (n === document.body) { partes.unshift('body'); break; }
    const p = n.parentElement, tag = n.tagName.toLowerCase();
    const iguales = p ? [...p.children].filter((c) => c.tagName === n.tagName) : [n];
    partes.unshift(iguales.length > 1 ? `${tag}:nth-of-type(${iguales.indexOf(n) + 1})` : tag);
  }
  return partes.join(' > ') || 'body';
}
const textoDe = (el) => (el.getAttribute?.('aria-label') || el.alt || el.textContent || '') // textContent: el texto tal cual, sin las mayúsculas que pone el estilo
  .replace(/\s+/g, ' ').trim().slice(0, 80);
const seccion = () => [...document.body.classList].find((c) => c.startsWith('sec-'))?.slice(4) ?? '';
const NOMBRE_SEC = { inicio: 'Inicio', nosotros: 'Nosotros', ubicacion: 'Ubicación', unidades: 'Unidades', disponibilidad: 'Disponibilidad', contacto: 'Contacto' };

// captura en grande sobre la página: se cierra con ×, clic fuera de la imagen o Esc
function verCaptura(img) {
  const v = document.createElement('div');
  v.className = 'rev-visor';
  v.innerHTML = `<img src="${img.src}" alt="${esc(img.alt)}"><button type="button" class="rev-x" aria-label="Cerrar">×</button>`;
  const cerrar = () => { v.remove(); removeEventListener('keydown', tecla, true); };
  const tecla = (e) => { if (e.key === 'Escape') { e.stopPropagation(); cerrar(); } };
  v.onclick = (e) => { if (e.target.tagName !== 'IMG') cerrar(); };
  addEventListener('keydown', tecla, true);
  document.body.append(v);
  v.querySelector('.rev-x').focus();
}

function aviso(msg) {
  const a = Object.assign(document.createElement('p'), { className: 'rev-aviso', textContent: msg, role: 'status' });
  document.body.append(a);
  setTimeout(() => a.remove(), 3500);
}
