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
// cercanas al ángulo actual se decodifican por adelantado fuera del hilo principal (ImageBitmap); al girar se funden dos
// fotos vecinas según el ángulo exacto y la cámara se interpola entre las dos. Al detenerse se trae la de reposo (máxima
// calidad) de esa toma y se funde encima. Todo se pinta en un lienzo 2D (#orbimg) en el mismo cuadro que la escena 3D.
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

  // --- Fotos: blobs de movimiento (todas), mapas de bits decodificados (las cercanas) y la de reposo de la toma actual
  const blobs = new Map(), bitmaps = new Map(), decoding = new Set();
  const hdBlobs = new Map(); let hd = null; // hd = { i, bmp, t0 }
  let pos = slot(state.want);  // posición mostrada (índice con fracción)
  let target = pos;            // posición pedida
  let moving = false, lastMove = 0, drawn = '', cleared = false;

  function fetchBlob(u) { return fetch(u).then((r) => (r.ok ? r.blob() : Promise.reject(new Error(r.status)))); }
  function preload() {
    if (state.started) return;
    state.started = true;
    const c = Math.round(slot(state.want));
    const order = [...Array(N).keys()].sort((a, b) => Math.min(Math.abs(a - c), N - Math.abs(a - c)) - Math.min(Math.abs(b - c), N - Math.abs(b - c)));
    let next = 0;
    const worker = () => { // 6 descargas en paralelo, las más cercanas primero
      if (next >= order.length) return;
      const i = order[next++];
      fetchBlob(url(TIER.m, FRAMES[i])).then((b) => { blobs.set(i, b); state.loaded.add(FRAMES[i]); want(); }).catch(() => {}).finally(worker);
    };
    for (let k = 0; k < 6; k++) worker();
  }
  // mantiene decodificadas las fotos alrededor de la posición (más hacia donde se gira) y libera las lejanas
  function want() {
    const c = Math.round(target), dir = Math.sign(target - pos) || 1, half = TIER.keep >> 1;
    const need = [];
    for (let k = 0; k <= half + 4; k++) for (const s of k ? [c + dir * k, c - dir * k] : [c]) {
      const i = ((s % N) + N) % N;
      if (!need.includes(i) && (k <= half || Math.sign(s - c) === dir)) need.push(i);
    }
    for (const i of need.slice(0, TIER.keep)) {
      if (bitmaps.has(i) || decoding.has(i) || !blobs.has(i)) continue;
      decoding.add(i);
      createImageBitmap(blobs.get(i)).then((b) => { bitmaps.set(i, b); invalidate(); }).catch(() => {}).finally(() => decoding.delete(i));
    }
    const keepSet = new Set(need.slice(0, TIER.keep + 6));
    for (const [i, b] of bitmaps) if (!keepSet.has(i)) { b.close(); bitmaps.delete(i); }
  }
  // foto de reposo (máxima calidad) para la toma actual; se funde encima en 200 ms
  let hdAsk = -1;
  function askHd(i) {
    if (hdAsk === i || (hd && hd.i === i)) return;
    hdAsk = i;
    const go = (b) => createImageBitmap(b).then((bmp) => {
      if (hdAsk !== i || moving) { bmp.close(); return; }
      hd?.bmp.close();
      hd = { i, bmp, t0: performance.now() }; invalidate();
    });
    if (hdBlobs.has(i)) { go(hdBlobs.get(i)); return; }
    fetchBlob(url(TIER.hd, FRAMES[i])).then((b) => {
      hdBlobs.set(i, b);
      if (hdBlobs.size > 8) hdBlobs.delete(hdBlobs.keys().next().value); // las 8 últimas en memoria
      go(b);
    }).catch(() => {});
  }

  // --- Cámara: la de la foto, interpolada entre dos fotos vecinas cuando se está entre ellas
  const pa = new THREE.Vector3(), pb = new THREE.Vector3(), qa = new THREE.Quaternion(), qb = new THREE.Quaternion();
  function setCamera(i, j, t) {
    const A = DRON.poses[FRAMES[i]], B = DRON.poses[FRAMES[j]];
    camera.position.copy(pa.fromArray(A.p).lerp(pb.fromArray(B.p), t));
    camera.up.set(0, 1, 0);
    camera.quaternion.copy(qa.fromArray(A.q).slerp(qb.fromArray(B.q), t));
  }
  // el bitmap disponible más cercano a una posición (si la exacta aún no está decodificada)
  function nearestReady(i) {
    for (let k = 0; k < N / 2; k++) for (const s of [i + k, i - k]) { const j = ((s % N) + N) % N; if (bitmaps.has(j)) return j; }
    return -1;
  }

  // Pinta la foto en el lienzo y deja la cámara lista. Devuelve true si hubo cambio (hay que redibujar la escena 3D).
  function paint(now, blend) {
    let i = blend ? Math.floor(pos) : Math.round(pos), t = blend ? pos - Math.floor(pos) : 0;
    i = ((i % N) + N) % N;
    let j = (i + 1) % N;
    if (t < 0.02 || t > 0.98) { if (t > 0.98) i = j; t = 0; }
    if (!bitmaps.has(i)) { const k = nearestReady(i); if (k < 0) return false; i = k; t = 0; }
    if (t && !bitmaps.has(j)) t = 0;
    const hdOn = hd && hd.i === i && !t && !moving;
    const fade = hdOn ? Math.min(1, (now - hd.t0) / 200) : 0;
    const key = `${i}|${t.toFixed(3)}|${hdOn ? fade.toFixed(2) : '-'}|${view.width}`;
    if (key === drawn) return false;
    drawn = key;
    const W = view.width, H = view.height;
    ctx.globalAlpha = 1;
    ctx.drawImage(bitmaps.get(i), 0, 0, W, H);
    if (t) { ctx.globalAlpha = t; ctx.drawImage(bitmaps.get(j), 0, 0, W, H); }
    if (hdOn) { ctx.globalAlpha = fade; ctx.drawImage(hd.bmp, 0, 0, W, H); }
    ctx.globalAlpha = 1;
    setCamera(i, j, t);
    state.angle = FRAMES[i];
    info.textContent = `${FRAMES[i]}° · arrastra o usa ← →` + (state.loaded.size < N ? ` · cargando ${state.loaded.size}/${N}` : '');
    return true;
  }

  // --- Movimiento: arrastre con inercia, flechas a velocidad fija y asentamiento suave en la foto más cercana
  let vel = 0, dragX = null, lastX = 0, lastT = 0, keyDir = 0;
  const SNAP = 10; // rapidez del asentamiento (1/s)
  function tick(now) {
    if (!state.active) return false;
    const dt = Math.min(0.05, (now - (tick.last ?? now)) / 1000); tick.last = now;
    if (keyDir) target += keyDir * 20 * dt;                   // 60°/s = 20 fotos/s
    else if (dragX === null && Math.abs(vel) > 2.5) { target += vel * dt; vel *= Math.exp(-3.2 * dt); } // inercia
    else if (dragX === null) { vel = 0; target += (Math.round(target) - target) * Math.min(1, SNAP * dt); } // asentar
    const before = pos;
    pos += (target - pos) * Math.min(1, 22 * dt);
    if (Math.abs(target - pos) < 0.002) pos = target;
    moving = dragX !== null || keyDir !== 0 || Math.abs(vel) > 2.5 || Math.abs(pos - Math.round(pos)) > 0.004;
    if (moving) lastMove = now;
    if (pos !== before || moving) { want(); state.want = angleOf(target); }
    if (!moving && now - lastMove > 90 && state.loaded.size) askHd(((Math.round(pos) % N) + N) % N);
    // fundido entre fotos solo con giro activo (arrastre, flechas o inercia); al asentarse, la foto más cercana sin mezcla
    const spinning = dragX !== null || keyDir !== 0 || Math.abs(vel) > 2.5;
    return paint(now, spinning) || (hd && now - hd.t0 < 220);
  }

  // aviso de giro (#spin-hint): se muestra al entrar y se oculta al primer giro o a los 6 s
  let hintTimer = null;
  const hideHint = () => { clearTimeout(hintTimer); document.body.classList.remove('spin-hint'); };
  const showHint = () => { document.body.classList.add('spin-hint'); clearTimeout(hintTimer); hintTimer = setTimeout(hideHint, 6000); };
  addEventListener('almar:disponibilidad', () => { if (state.active) showHint(); }); // al abrir la sección (showcase.js)

  // arrastrar en horizontal gira (vuelta completa); cada 12 px una foto (3°), como antes 4 px por grado
  canvas.addEventListener('pointerdown', (e) => {
    if (!state.active || fixed() || e.button !== 0) return;
    hideHint(); dragX = lastX = e.clientX; lastT = performance.now(); vel = 0;
  });
  addEventListener('pointermove', (e) => {
    if (!state.active || dragX === null) return;
    const now = performance.now(), d = -(e.clientX - lastX) / 12; // arrastrar a la derecha: ángulo menor
    target += d;
    const dt = Math.max(0.008, (now - lastT) / 1000);
    vel = vel * 0.6 + (d / dt) * 0.4; // fotos por segundo, suavizado
    lastX = e.clientX; lastT = now; dragX = e.clientX;
  });
  addEventListener('pointerup', () => {
    if (dragX === null) return;
    if (performance.now() - lastT > 80) vel = 0; // se soltó quieto: sin inercia
    vel = Math.max(-40, Math.min(40, vel));
    dragX = null;
  });
  addEventListener('keydown', (e) => {
    if (!state.active || fixed() || (e.code !== 'ArrowLeft' && e.code !== 'ArrowRight')) return;
    e.preventDefault();
    if (e.repeat) return;
    hideHint(); vel = 0;
    keyDir = e.code === 'ArrowLeft' ? 1 : -1;
  });
  addEventListener('keyup', (e) => {
    if ((e.code === 'ArrowLeft' && keyDir === 1) || (e.code === 'ArrowRight' && keyDir === -1)) keyDir = 0;
  });
  addEventListener('blur', () => { keyDir = 0; });
  function jumpTo(a) { target = pos = slot(a); vel = 0; drawn = ''; want(); invalidate(); }
  // al volver a Inicio con la órbita ya abierta, regresa a su toma fija
  addEventListener('almar:seccion', () => { if (state.active && fixed()) jumpTo(INICIO); });

  // la foto y el lienzo 3D comparten un rectángulo con la proporción del fotograma que cubre toda la ventana (sin barras;
  // se recortan los bordes que sobran), para que coincidan píxel a píxel
  function layout() {
    const w = Math.max(innerWidth, innerHeight * ASPECT), h = w / ASPECT;
    const box = { left: `${(innerWidth - w) / 2}px`, top: `${(innerHeight - h) / 2}px`, width: `${w}px`, height: `${h}px` };
    Object.assign(canvas.style, { inset: 'auto', ...box });
    Object.assign(view.style, box);
    const px = Math.min(Math.round(w * Math.min(devicePixelRatio, 2)), TIER.hd === 'hd2880' ? 2880 : 1920);
    if (view.width !== px) { view.width = px; view.height = Math.round(px / ASPECT); drawn = ''; }
    renderer.setSize(w, h, false);
    camera.aspect = PROJ_ASPECT;
    camera.fov = FOV;
    camera.updateProjectionMatrix();
    invalidate();
  }

  return {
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
      onLeave?.();
    },
    // pasada 1: IFC como máscara de profundidad (transparente); pasada 2: solo los prismas (capa 1) sobre esa profundidad.
    // Sin prismas a la vista no se dibuja nada (solo se limpia una vez): la foto ya es toda la imagen.
    render() {
      placePois();
      const any = units?.anyVisible() ?? true;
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
}
