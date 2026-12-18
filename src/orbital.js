import * as THREE from 'three';
import DRON from '../data/orbital_dron.json';

// Órbita realista: fondo = fotogramas del video de dron DJI_0682 (órbita del 2-dic-2026) con la maqueta del render de
// Twinmotion insertada encima (ver public/orbital_render), y el IFC en vivo. El IFC no se ve: solo escribe profundidad
// (para que los edificios tapen los prismas) y los prismas de apartamentos se dibujan después, con la misma cámara.
//
// Los renders se hicieron desde las cámaras del dron (CAMARAS_DRON_DJI_0682_TM_CADA_3_GRADOS.csv): una foto cada 3°
// (ángulo visto desde el pivote "Todas": 0° al sur, crece hacia el este). La cámara de cada una sale de COLMAP
// (fotogramas sin distorsión de lente, modelo pinhole) ubicada en la escena con el GPS del vuelo y el DSM de la
// ortofoto: data/orbital_dron.json. 117 vistas, vuelta completa (sin 141°-147°, donde no hay video: de 138° se pasa a 150°).
//
// Fluidez (13-dic-2026): cada foto viene en dos tamaños. Las de movimiento (livianas) se descargan todas al entrar y las
// cercanas al ángulo actual se decodifican por adelantado fuera del hilo principal (ImageBitmap), así cada cambio de toma
// es inmediato. Al detenerse se trae la de reposo (máxima calidad) de esa toma y se funde encima. Sin inercia ni fundido
// entre tomas (13-dic-2026, pedido del usuario: el recorrido extra al soltar y el cartel del club deslizándose molestaban). Todo se pinta en un lienzo 2D (#orbimg) en el mismo cuadro que la escena 3D.
const FALTAN = new Set([141, 144, 147]);
const FRAMES = Object.keys(DRON.poses).map(Number).filter((a) => a % 3 === 0 && !FALTAN.has(a)).sort((a, b) => a - b);
const N = FRAMES.length;
const VERSION = '20261213'; // cambia con cada entrega de fotos: evita que el navegador muestre fotos viejas en caché
// tamaños según el ancho real en píxeles del rectángulo de la foto (celular o escritorio, pantallas de alta densidad)
const ASPECT = DRON.width / DRON.height;
const SPAN = Math.max(innerWidth, innerHeight * ASPECT) * Math.min(devicePixelRatio, 2);
const LOW_MEM = (navigator.deviceMemory ?? 8) <= 4 || matchMedia('(pointer: coarse)').matches; // celulares y tabletas: poca memoria para fotos
const BIG = SPAN > 1100 && !LOW_MEM; // escritorio: fotos de movimiento de 1600 px; celular o poca memoria: 960 px
const TIER = { m: BIG ? 'm1600' : 'm960', hd: SPAN > 1920 && !LOW_MEM ? 'hd2880' : 'hd1920', keep: BIG ? 34 : 20 };
const url = (dir, a) => `/orbital_render/${dir}/DRON_${String(a).padStart(3, '0')}.jpg?v=${VERSION}`;
// proyección pinhole (fx ≠ fy): campo vertical por fy y aspecto de proyección corregido por fy/fx
const FOV = THREE.MathUtils.radToDeg(2 * Math.atan(DRON.height / 2 / DRON.fy));
const PROJ_ASPECT = (DRON.width * DRON.fy) / (DRON.height * DRON.fx);
const params = new URLSearchParams(location.search);
// Puntos de interés: tarjeta con flecha anclada a un punto del terreno (coordenadas de la escena), que sigue a cada foto.
// Club: ubicado sobre la vista de 357° (punto señalado por el usuario) con la nube de puntos del video, ~520 m al norte.
const POIS = [{ el: 'poi-club', p: [-136.87, 2.3, -434.04] }];
// En Inicio la vista queda fija en esta toma, sin giro (pedido del usuario, 9-dic-2026)
const INICIO = 267;
const fixed = () => document.body.classList.contains('sec-inicio');

// Disponibilidad: el giro queda centrado en el proyecto. El material de dron no está centrado (el proyecto se mueve entre
// el 37 % y el 67 % del ancho según el ángulo), así que en vez de volver a renderizar se recorta y reencuadra aquí: de cada
// fotograma se muestra un rectángulo de RECORTE (fracción del ancho y del alto, misma proporción que la foto) centrado
// en CENTRO, sin salirse de la imagen. La cámara 3D usa el mismo rectángulo (setViewOffset). Inicio queda sin recorte.
const CENTRO = [-15.36, 55.77, -22.14]; // punto medio entre las dos torres (coordenadas de la escena)
// 15-dic-2026, pedido del usuario: sin zoom en Disponibilidad (se ve igual de amplio que Inicio); con 1 el recorte es la
// foto completa y el proyecto ya no queda centrado al girar
const RECORTE = 1;                      // fracción visible; 0.8 = zoom 1,25x
const centered = () => document.body.classList.contains('sec-disponibilidad');
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
// origen del recorte (fracción de la imagen) para cada fotograma: CENTRO proyectado con la pose calibrada
const CROP = FRAMES.map((a) => {
  const { p, q } = DRON.poses[a];
  const c = new THREE.Vector3(CENTRO[0] - p[0], CENTRO[1] - p[1], CENTRO[2] - p[2])
    .applyQuaternion(new THREE.Quaternion().fromArray(q).conjugate());
  const u = 0.5 + (DRON.fx * c.x) / -c.z / DRON.width, v = 0.5 - (DRON.fy * c.y) / -c.z / DRON.height;
  const h = RECORTE / 2;
  return { x0: clamp(u, h, 1 - h) - h, y0: clamp(v, h, 1 - h) - h };
});

const wrap = (a) => ((a % 360) + 360) % 360;
const gap = (f, a) => Math.abs(((f - a + 540) % 360) - 180); // distancia angular
// posición continua en la lista de fotos (índice con fracción) para un ángulo; el hueco 138°-150° cuenta como un paso
function slot(a) {
  a = wrap(a);
  for (let i = 0; i < N; i++) {
    const f0 = FRAMES[i], f1 = i + 1 < N ? FRAMES[i + 1] : FRAMES[0] + 360;
    const x = a < f0 ? a + 360 : a;
    if (x >= f0 && x < f1) return i + (x - f0) / (f1 - f0);
  }
  return 0;
}
const angleOf = (s) => { // inverso de slot
  s = ((s % N) + N) % N;
  const i = Math.floor(s), f0 = FRAMES[i], f1 = i + 1 < N ? FRAMES[i + 1] : FRAMES[0] + 360;
  return wrap(f0 + (f1 - f0) * (s - i));
};

export function createOrbital({ renderer, scene, camera, canvas, invalidate, units, onEnter, onLeave }) {
  const view = document.getElementById('orbimg');
  const ctx = view.getContext('2d', { alpha: false });
  const info = document.getElementById('orbinfo');
  const state = { active: false, angle: 30, want: 30, loaded: new Set(), started: false };
  // máscara de profundidad: invisible; con ?calib se ve el IFC en magenta translúcido para ajustar la alineación
  const mask = params.has('calib')
    ? new THREE.MeshBasicMaterial({ color: 0xff00ff, transparent: true, opacity: 0.35, depthWrite: true })
    : new THREE.MeshBasicMaterial({ colorWrite: false });

  // --- Fotos (13-dic-2026: calidad también al girar). Cada toma tiene la foto liviana (movimiento) y la de reposo (HD).
  // Las livianas se descargan todas al entrar; en escritorio, después se descargan también todas las HD en segundo plano
  // (las más cercanas al ángulo primero), y cada toma se muestra con la mejor que haya, también durante el giro.
  // Cada mapa de bits se decodifica ya recortado y al tamaño del lienzo (no al de la foto): menos memoria y la imagen
  // escalada una sola vez con calidad alta. Cuántas tomas se tienen listas alrededor del ángulo depende de esa memoria.
  const blobs = new Map(), hdBlobs = new Map(), bitmaps = new Map(), decoding = new Set(); // bitmaps: i → { bmp, hd, q, key, id }
  const blobQ = new Map(); // calidad de la foto liviana que hay de cada toma: 0 = m960 (la rápida), 1 = TIER.m
  const FULL_HD = !LOW_MEM;  // celulares y poca memoria: solo la HD de la toma detenida (las 8 últimas)
  const BUDGET = (LOW_MEM ? 120 : 320) * 1e6; // bytes para mapas de bits decodificados
  const PARALLEL = 4;        // decodificaciones a la vez
  let pos = slot(state.want);  // posición mostrada (índice con fracción)
  let target = pos;            // posición pedida
  let moving = false, lastMove = 0, drawn = '', cleared = false, bmpId = 0;
  const viewKey = () => `${centered() ? 'c' : '-'}|${view.width}`; // los mapas de bits de otro recorte o tamaño no sirven
  const keep = () => Math.max(12, Math.min(TIER.keep, Math.floor(BUDGET / (view.width * view.height * 4))));
  const ring = (a, b) => { const d = Math.abs(a - b) % N; return Math.min(d, N - d); };

  function fetchBlob(u) { return fetch(u).then((r) => (r.ok ? r.blob() : Promise.reject(new Error(r.status)))); }
  // 15-dic-2026: en producción, con una conexión normal, las 117 livianas de 1600 tardaban ~12 s y al girar hacia una
  // zona aún sin descargar la imagen se quedaba quieta y luego saltaba. Ahora primero baja la versión de 960 de todas
  // (14 MB), de lo grueso a lo fino (una de cada 8 alrededor de toda la torre, luego de cada 4, de cada 2 y el resto):
  // así a cualquier ángulo hay pronto una toma cerca. Después, en pantallas grandes, la de 1600; al final las HD.
  function preload() {
    if (state.started) return;
    state.started = true;
    const c = Math.round(slot(state.want));
    const nivel = (i) => { const o = ((i - c) % N + N) % N; return o % 8 === 0 ? 0 : o % 4 === 0 ? 1 : o % 2 === 0 ? 2 : 3; };
    const grueso = [...Array(N).keys()].sort((a, b) => nivel(a) - nivel(b) || ring(a, c) - ring(b, c));
    const fases = [['m960', 0, grueso]];
    if (TIER.m !== 'm960') fases.push([TIER.m, 1, null]); // la de 1600: la más cercana a donde se mira primero
    let fase = 0, next = 0, running = 6;
    const worker = () => { // 6 descargas en paralelo
      const [tier, q, orden] = fases[fase] ?? [];
      if (!tier) { if (--running === 0) preloadHd(); return; }
      let i;
      if (orden) { if (next >= orden.length) { fase++; next = 0; worker(); return; } i = orden[next++]; }
      else {
        const t = ((Math.round(target) % N) + N) % N; i = -1;
        for (let j = 0; j < N; j++) if ((blobQ.get(j) ?? -1) < q && !pedidas.has(j) && (i < 0 || ring(j, t) < ring(i, t))) i = j;
        if (i < 0) { fase++; worker(); return; }
        pedidas.add(i);
      }
      fetchBlob(url(tier, FRAMES[i])).then((b) => {
        if ((blobQ.get(i) ?? -1) < q) { blobs.set(i, b); blobQ.set(i, q); }
        state.loaded.add(FRAMES[i]); want();
      }).catch(() => {}).finally(worker);
    };
    const pedidas = new Set(); // de la fase de 1600, ya pedidas
    for (let k = 0; k < 6; k++) worker();
  }
  // todas las HD en segundo plano (solo escritorio), siempre la más cercana a donde se está mirando
  const hdAsked = new Set();
  function preloadHd() {
    if (!FULL_HD) return;
    const worker = () => {
      if (document.body.classList.contains('int-open')) { setTimeout(worker, 500); return; } // en pausa con el interior 360
      const c = ((Math.round(target) % N) + N) % N;
      let i = -1;
      for (let j = 0; j < N; j++) if (!hdAsked.has(j) && (i < 0 || ring(j, c) < ring(i, c))) i = j;
      if (i < 0) return;
      hdAsked.add(i);
      fetchBlob(url(TIER.hd, FRAMES[i])).then((b) => { hdBlobs.set(i, b); want(); }).catch(() => {}).finally(worker);
    };
    for (let k = 0; k < 3; k++) worker();
  }
  // decodifica la mejor foto de una toma, recortada (Disponibilidad) y al tamaño del lienzo
  function decode(i) {
    const isHd = hdBlobs.has(i), q = isHd ? 2 : blobQ.get(i) ?? 0, key = viewKey(), crop = centered() ? CROP[i] : null;
    decoding.add(i);
    createImageBitmap(isHd ? hdBlobs.get(i) : blobs.get(i)).then((full) => {
      const fw = full.width, fh = full.height;
      const sx = crop ? crop.x0 * fw : 0, sy = crop ? crop.y0 * fh : 0, sw = crop ? RECORTE * fw : fw, sh = crop ? RECORTE * fh : fh;
      const rw = Math.min(view.width, Math.round(sw)), rh = Math.round((rw * sh) / sw); // nunca más grande que el original
      return createImageBitmap(full, sx, sy, sw, sh, { resizeWidth: rw, resizeHeight: rh, resizeQuality: 'high' }).finally(() => full.close());
    }).then((bmp) => {
      if (key !== viewKey()) { bmp.close(); return; }
      bitmaps.get(i)?.bmp.close();
      bitmaps.set(i, { bmp, hd: isHd, q, key, id: ++bmpId });
      invalidate();
    }).catch(() => {}).finally(() => { decoding.delete(i); want(); });
  }
  // mantiene listas las tomas alrededor de la posición (más hacia donde se gira), mejora a HD las que ya la tienen y
  // libera las lejanas
  function want() {
    const K = keep(), c = Math.round(target), dir = Math.sign(target - pos) || 1, half = K >> 1, key = viewKey();
    const need = [];
    for (let k = 0; k <= half + 4; k++) for (const s of k ? [c + dir * k, c - dir * k] : [c]) {
      const i = ((s % N) + N) % N;
      if (!need.includes(i) && (k <= half || Math.sign(s - c) === dir)) need.push(i);
    }
    for (const i of need.slice(0, K)) {
      if (decoding.size >= PARALLEL) break;
      if (decoding.has(i) || (!blobs.has(i) && !hdBlobs.has(i))) continue;
      const b = bitmaps.get(i);
      const mejor = hdBlobs.has(i) ? 2 : blobQ.get(i) ?? 0; // llegó una versión mejor que la decodificada
      if (!b || b.key !== key || b.q < mejor) decode(i);
    }
    const keepSet = new Set(need.slice(0, K + 6));
    for (const [i, b] of bitmaps) if (!keepSet.has(i)) { b.bmp.close(); bitmaps.delete(i); }
  }
  // HD de la toma detenida, si aún no está (al entrar, o en celulares, que no descargan todas)
  function askHd(i) {
    if (hdBlobs.has(i) || hdAsked.has(i)) return;
    hdAsked.add(i);
    fetchBlob(url(TIER.hd, FRAMES[i])).then((b) => {
      hdBlobs.set(i, b);
      if (!FULL_HD && hdBlobs.size > 8) { const old = hdBlobs.keys().next().value; hdBlobs.delete(old); hdAsked.delete(old); } // las 8 últimas
      want();
    }).catch(() => hdAsked.delete(i));
  }

  // --- Cámara: la de la foto que se ve, con el mismo recorte que la foto (o sin recorte)
  function setCamera(i, crop) {
    const { p, q } = DRON.poses[FRAMES[i]];
    camera.position.fromArray(p);
    camera.up.set(0, 1, 0);
    camera.quaternion.fromArray(q);
    if (crop) {
      const W = DRON.width, H = DRON.height;
      camera.setViewOffset(W, H, crop.x0 * W, crop.y0 * H, RECORTE * W, RECORTE * H);
      camera.aspect = PROJ_ASPECT; // setViewOffset pone aspect = W/H; la proyección calibrada (fx ≠ fy) usa PROJ_ASPECT
      camera.updateProjectionMatrix();
    } else if (camera.view?.enabled) camera.clearViewOffset();
    // al día de inmediato: el cartel del club y la selección de apartamentos (rayo del mouse) usan esta matriz, y three.js
    // solo la actualiza sola al dibujar la escena 3D, que sin prismas a la vista no se dibuja
    camera.updateMatrixWorld();
  }
  // la toma lista más cercana a una posición (si la exacta aún no está decodificada)
  const ready = (j) => bitmaps.get(j)?.key === viewKey();
  function nearestReady(i) {
    for (let k = 0; k < N / 2; k++) for (const s of [i + k, i - k]) { const j = ((s % N) + N) % N; if (ready(j)) return j; }
    return -1;
  }

  // Pinta la foto en el lienzo y deja la cámara lista. Una sola foto por cuadro, con su cámara exacta: así los prismas y
  // los puntos de interés quedan clavados al terreno. Devuelve true si hubo cambio (hay que redibujar la escena 3D).
  function paint() {
    let i = ((Math.round(pos) % N) + N) % N;
    if (!ready(i)) { i = nearestReady(i); if (i < 0) return false; }
    const b = bitmaps.get(i), key = `${i}|${b.id}`;
    if (key === drawn) return false;
    drawn = key;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(b.bmp, 0, 0, view.width, view.height); // ya viene recortada (Disponibilidad) y casi a este tamaño
    setCamera(i, centered() ? CROP[i] : null);
    state.angle = FRAMES[i];
    // carga de las tomas: línea fina arriba (index.html dibuja #orbinfo con --p); el texto queda para lectores de pantalla
    info.style.setProperty('--p', (state.loaded.size / N).toFixed(3)); info.classList.toggle('listo', state.loaded.size >= N);
    info.textContent = `Vista a ${FRAMES[i]}°` + (state.loaded.size < N ? ` · cargando ${state.loaded.size} de ${N}` : '');
    return true;
  }

  // --- Movimiento: la toma sigue al arrastre sin retraso y se detiene donde se suelta (sin inercia); flechas a 60°/s
  let dragX = null, keyDir = 0;
  function tick(now) {
    if (!state.active) return false;
    const dt = Math.min(0.05, (now - (tick.last ?? now)) / 1000); tick.last = now;
    if (keyDir) target += keyDir * 20 * dt; // 60°/s = 20 fotos/s
    const before = pos;
    pos = target;
    moving = dragX !== null || keyDir !== 0;
    if (moving) lastMove = now;
    if (pos !== before) { want(); state.want = angleOf(target); }
    if (!moving && now - lastMove > 90 && state.loaded.size) askHd(((Math.round(pos) % N) + N) % N);
    return paint();
  }

  // aviso de giro (#spin-hint): se muestra al entrar y se oculta al primer giro o a los 6 s
  let hintTimer = null;
  const hideHint = () => { clearTimeout(hintTimer); document.body.classList.remove('spin-hint'); };
  // una vez por visita: al volver a la sección ya no se repite
  const showHint = () => {
    if (sessionStorage.getItem('almar-giro')) return; sessionStorage.setItem('almar-giro', '1');
    document.body.classList.add('spin-hint'); clearTimeout(hintTimer); hintTimer = setTimeout(hideHint, 5000);
  };
  addEventListener('almar:disponibilidad', () => { if (state.active) showHint(); }); // al abrir la sección (showcase.js)

  // arrastrar en horizontal gira (vuelta completa); cada 12 px una foto (3°), como antes 4 px por grado
  let lastX = 0;
  canvas.addEventListener('pointerdown', (e) => {
    if (!state.active || fixed() || e.button !== 0) return;
    hideHint(); dragX = lastX = e.clientX;
  });
  addEventListener('pointermove', (e) => {
    if (!state.active || dragX === null) return;
    target -= (e.clientX - lastX) / 12; // arrastrar a la derecha: ángulo menor
    lastX = dragX = e.clientX;
  });
  addEventListener('pointerup', () => { if (dragX !== null) { dragX = null; target = Math.round(target); } });
  addEventListener('keydown', (e) => {
    if (!state.active || fixed() || document.body.classList.contains('int-open') || (e.code !== 'ArrowLeft' && e.code !== 'ArrowRight')) return;
    e.preventDefault();
    if (e.repeat) return;
    hideHint();
    keyDir = e.code === 'ArrowLeft' ? 1 : -1;
  });
  addEventListener('keyup', (e) => {
    if ((e.code === 'ArrowLeft' && keyDir === 1) || (e.code === 'ArrowRight' && keyDir === -1)) { keyDir = 0; target = Math.round(target); }
  });
  addEventListener('blur', () => { keyDir = 0; target = Math.round(target); });
  function jumpTo(a) { target = pos = Math.round(slot(a)); drawn = ''; want(); invalidate(); }
  // al volver a Inicio con la órbita ya abierta, regresa a su toma fija
  // al cambiar de sección se vuelve a pintar: el recorte de Disponibilidad entra o sale
  addEventListener('almar:seccion', () => {
    if (!state.active) return;
    if (fixed()) jumpTo(INICIO); else { drawn = ''; want(); invalidate(); }
  });

  // la foto y el lienzo 3D comparten un rectángulo con la proporción del fotograma que cubre toda la ventana (sin barras;
  // se recortan los bordes que sobran), para que coincidan píxel a píxel
  function layout() {
    const w = Math.max(innerWidth, innerHeight * ASPECT), h = w / ASPECT;
    const box = { left: `${(innerWidth - w) / 2}px`, top: `${(innerHeight - h) / 2}px`, width: `${w}px`, height: `${h}px` };
    Object.assign(canvas.style, { inset: 'auto', ...box });
    Object.assign(view.style, box);
    const px = Math.min(Math.round(w * Math.min(devicePixelRatio, 2)), TIER.hd === 'hd2880' ? 2880 : 1920);
    if (view.width !== px) { view.width = px; view.height = Math.round(px / ASPECT); drawn = ''; want(); }
    renderer.setSize(w, h, false);
    camera.aspect = PROJ_ASPECT;
    camera.fov = FOV;
    camera.updateProjectionMatrix();
    invalidate();
  }

  // Observaciones de revisión en la vista exterior (revision.js): el clic toca el modelo 3D (IFC e implantación, capa 0) y
  // el punto queda en coordenadas de la escena; los pines se proyectan con la cámara de la foto y se ocultan si el modelo
  // los tapa desde esa toma (se calcula una vez por toma y pin). alDibujar se llama tras cada cuadro de la órbita.
  const rayo = new THREE.Raycaster(), ndc = new THREE.Vector2(), dir = new THREE.Vector3();
  rayo.layers.set(0);
  const revision = {
    alDibujar: null,
    activo: () => state.active && centered() && !document.body.classList.contains('int-open'),
    angulo: () => state.angle,
    punto(cx, cy) {
      camera.updateMatrixWorld();
      const r = canvas.getBoundingClientRect();
      ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
      rayo.setFromCamera(ndc, camera); rayo.far = Infinity;
      const hit = rayo.intersectObjects(scene.children, true)[0];
      return hit ? hit.point.toArray().map((n) => +n.toFixed(2)) : null;
    },
    proyectar(p) {
      v.fromArray(p).project(camera);
      if (v.z >= 1) return null;
      const box = canvas.getBoundingClientRect();
      return [box.left + (v.x + 1) / 2 * box.width, box.top + (1 - v.y) / 2 * box.height];
    },
    visible(p) { // ¿lo tapa el modelo desde la cámara de esta toma? (1 m de tolerancia: el punto está sobre una superficie)
      v.fromArray(p); dir.subVectors(v, camera.position);
      const d = dir.length();
      rayo.set(camera.position, dir.normalize()); rayo.far = d;
      const hit = rayo.intersectObjects(scene.children, true)[0];
      return !hit || hit.distance > d - 1;
    },
    captura: () => view.toDataURL('image/jpeg', 0.85), // la foto de la toma (el modelo 3D es invisible)
    irA: (a) => jumpTo(a),
  };

  return {
    revision,
    get active() { return state.active; },
    state,
    tier: `${TIER.m}/${TIER.hd}`,
    layout,
    tick,
    enter() {
      state.active = true;
      onEnter?.();
      document.body.classList.add('real');
      layout();
      const a = fixed() ? INICIO : state.angle;
      state.want = a;
      jumpTo(a);
      // en la toma de entrada primero la foto de reposo, para que la página abra con la máxima calidad
      askHd(((Math.round(pos) % N) + N) % N);
      preload();
      showHint();
    },
    leave() {
      hideHint();
      state.active = false;
      document.body.classList.remove('real');
      canvas.style.cssText = '';
      camera.clearViewOffset();
      onLeave?.();
    },
    // pasada 1: IFC como máscara de profundidad (transparente); pasada 2: solo los prismas (capa 1) sobre esa profundidad.
    // Sin prismas a la vista no se dibuja nada (solo se limpia una vez): la foto ya es toda la imagen.
    render() {
      placePois();
      revision.alDibujar?.();
      const any = params.has('calib') || (units?.anyVisible() ?? true); // con ?calib la máscara se ve siempre
      if (!any && cleared) return;
      cleared = !any;
      renderer.setClearColor(0x000000, 0);
      if (!any) { renderer.clear(); return; }
      camera.layers.set(0);
      scene.overrideMaterial = mask;
      renderer.autoClear = true;
      renderer.render(scene, camera);
      scene.overrideMaterial = null;
      camera.layers.set(1);
      renderer.autoClear = false;
      renderer.render(scene, camera);
      renderer.autoClear = true;
      camera.layers.enable(0);
    },
  };

  // ubica cada punto de interés en pantalla con la cámara de la foto; se oculta si queda detrás o fuera de la vista
  function placePois() {
    // la matriz de la cámara solo se actualiza sola al dibujar la escena 3D, y sin prismas a la vista no se dibuja
    camera.updateMatrixWorld();
    const box = canvas.getBoundingClientRect();
    for (const poi of pois) {
      v.fromArray(poi.p).project(camera);
      const x = box.left + (v.x + 1) / 2 * box.width, y = box.top + (1 - v.y) / 2 * box.height;
      const on = v.z < 1 && x > 40 && x < innerWidth - 40 && y > 60 && y < innerHeight - 20;
      poi.node.classList.toggle('on', on);
      if (on) poi.node.style.transform = `translate(${x}px,${y}px) translate(-50%,-100%)`;
    }
  }
}
const v = new THREE.Vector3();
const pois = POIS.map((p) => ({ ...p, node: document.getElementById(p.el) })).filter((p) => p.node);
// clic en la etiqueta: abre su ficha (diálogo); se cierra con ×, Esc o clic fuera
for (const { node } of pois) {
  const btn = node.querySelector('button[data-dlg]'), dlg = btn && document.getElementById(btn.dataset.dlg);
  if (!dlg) continue;
  btn.addEventListener('click', () => dlg.showModal());
  dlg.querySelector('.poi-x')?.addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  // miniaturas de la ficha: cada una pasa a ser la foto de portada
  const portada = dlg.querySelector('.club-portada img');
  dlg.querySelectorAll('[data-foto]').forEach((b, _, todas) => b.addEventListener('click', () => {
    portada.src = b.dataset.foto; portada.alt = b.dataset.alt;
    todas.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  }));
}
