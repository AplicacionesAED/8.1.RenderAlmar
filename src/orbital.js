import * as THREE from 'three';
import DRON from '../data/orbital_dron.json';

// Órbita realista: fondo = fotogramas del video de dron DJI_0682 (órbita del 2-dic-2026) con la maqueta del render de
// Twinmotion insertada encima (ver public/orbital_render), y el IFC en vivo. El IFC no se ve: solo escribe profundidad
// (para que los edificios tapen los prismas) y los prismas de apartamentos se dibujan después, con la misma cámara.
//
// Los renders se hicieron desde las cámaras del dron (CAMARAS_DRON_DJI_0682_TM_CADA_3_GRADOS.csv): una foto cada 3°
// (ángulo visto desde el pivote "Todas": 0° al sur, crece hacia el este). La cámara de cada una sale de COLMAP
// (fotogramas sin distorsión de lente, modelo pinhole) ubicada en la escena con el GPS del vuelo y el DSM de la
// ortofoto: data/orbital_dron.json. Entrega completa (4-dic-2026): 117 vistas, vuelta completa (sin 141°-147°, donde
// no hay video: de 138° se pasa a 150°).
const FALTAN = new Set([141, 144, 147]);
const FRAMES = Object.keys(DRON.poses).map(Number).filter((a) => a % 3 === 0 && !FALTAN.has(a)).sort((a, b) => a - b);
const VERSION = '20261204b'; // cambia con cada entrega de fotos: evita que el navegador muestre fotos viejas en caché
const url = (a) => `/orbital_render/DRON_${String(a).padStart(3, '0')}.jpg?v=${VERSION}`;
// proyección pinhole (fx ≠ fy): campo vertical por fy y aspecto de proyección corregido por fy/fx
const ASPECT = DRON.width / DRON.height;
const FOV = THREE.MathUtils.radToDeg(2 * Math.atan(DRON.height / 2 / DRON.fy));
const PROJ_ASPECT = (DRON.width * DRON.fy) / (DRON.height * DRON.fx);
const params = new URLSearchParams(location.search);
// Puntos de interés: tarjeta con flecha anclada a un punto del terreno (coordenadas de la escena), que sigue a cada foto.
// Club: ubicado sobre la vista de 357° (punto señalado por el usuario) con la nube de puntos del video, ~520 m al norte.
const POIS = [{ el: 'poi-club', p: [-136.87, 2.3, -434.04] }];
// En Inicio la vista queda fija en esta toma, sin giro (pedido del usuario, 9-dic-2026)
const INICIO = 267;
const fixed = () => document.body.classList.contains('sec-inicio');

export function createOrbital({ renderer, scene, camera, canvas, onEnter, onLeave }) {
  const img = document.getElementById('orbimg');
  const info = document.getElementById('orbinfo');
  const state = { active: false, angle: 30, want: 30, loaded: new Set(), started: false };
  // máscara de profundidad: invisible; con ?calib se ve el IFC en magenta translúcido para ajustar la alineación
  const mask = params.has('calib')
    ? new THREE.MeshBasicMaterial({ color: 0xff00ff, transparent: true, opacity: 0.35, depthWrite: true })
    : new THREE.MeshBasicMaterial({ colorWrite: false });

  const gap = (f, a) => Math.abs(((f - a + 540) % 360) - 180); // distancia angular
  const nearest = (a, list = FRAMES) => list.reduce((b, f) => (gap(f, a) < gap(b, a) ? f : b), list[0]);

  const poseFor = (a) => DRON.poses[a];

  // La cámara sigue siempre a la foto que se ve: si la del ángulo pedido aún no descargó, se muestra la cargada más
  // cercana (con su cámara) y se cambia cuando llegue. Antes la cámara avanzaba con la foto vieja en pantalla.
  // La foto se decodifica antes de cambiarla y la cámara se mueve en ese mismo momento, para que no quede un cuadro
  // con la cámara nueva sobre la foto anterior; si llegan varias, solo se aplica la más reciente.
  let asked = 0, applied = 0;
  function showFrame(a) {
    state.want = a;
    if (!state.loaded.size) return;
    const f = nearest(a, [...state.loaded]);
    state.angle = f;
    const tok = ++asked, im = new Image();
    im.src = url(f);
    im.decode().catch(() => {}).then(() => {
      if (tok < applied) return;
      applied = tok;
      img.src = im.src;
      const { p, q } = poseFor(f);
      camera.position.fromArray(p);
      camera.up.set(0, 1, 0);
      camera.quaternion.fromArray(q);
    });
    info.textContent = `${f}° · arrastra o usa ← →` + (state.loaded.size < FRAMES.length ? ` · cargando ${state.loaded.size}/${FRAMES.length}` : '');
  }

  // la imagen y el lienzo comparten un rectángulo con la proporción del fotograma que cubre toda la ventana (sin barras;
  // se recortan los bordes que sobran), para que coincidan píxel a píxel
  function layout() {
    const w = Math.max(innerWidth, innerHeight * ASPECT), h = w / ASPECT;
    const box = { left: `${(innerWidth - w) / 2}px`, top: `${(innerHeight - h) / 2}px`, width: `${w}px`, height: `${h}px` };
    Object.assign(canvas.style, { inset: 'auto', ...box });
    Object.assign(img.style, box);
    renderer.setSize(w, h, false);
    camera.aspect = PROJ_ASPECT;
    camera.fov = FOV;
    camera.updateProjectionMatrix();
  }

  function preload() {
    if (state.started) return;
    state.started = true;
    // las más cercanas al ángulo actual primero
    const order = [...FRAMES].sort((a, b) => gap(a, state.want) - gap(b, state.want));
    for (const f of order) {
      const im = new Image();
      im.onload = () => {
        state.loaded.add(f);
        // si la recién llegada queda más cerca del ángulo pedido que la que se ve, se cambia (foto y cámara juntas)
        if (gap(f, state.want) < gap(state.angle, state.want) || state.loaded.size === 1 || state.loaded.size === FRAMES.length) showFrame(state.want);
        else info.textContent = `${state.angle}° · arrastra o usa ← → · cargando ${state.loaded.size}/${FRAMES.length}`;
      };
      im.src = url(f);
    }
  }

  // Al soltar el arrastre la vista pasa foto a foto hasta la de destino.
  const KEYS = FRAMES;
  let glide = null;
  function glideTo(target) {
    clearInterval(glide);
    let i = KEYS.indexOf(nearest(state.want));
    const j = KEYS.indexOf(target), n = KEYS.length;
    glide = setInterval(() => {
      const d = ((j - i + n + n / 2) % n) - n / 2; // camino más corto alrededor de la vuelta
      if (Math.abs(d) < 1) { clearInterval(glide); glide = null; showFrame(target); return; }
      i = (i + Math.sign(d) + n) % n;
      showFrame(KEYS[i]);
    }, 30);
  }

  // aviso de giro (#spin-hint): se muestra al entrar y se oculta al primer giro o a los 6 s
  let hintTimer = null;
  const hideHint = () => { clearTimeout(hintTimer); document.body.classList.remove('spin-hint'); };
  const showHint = () => { document.body.classList.add('spin-hint'); clearTimeout(hintTimer); hintTimer = setTimeout(hideHint, 6000); };
  addEventListener('almar:disponibilidad', () => { if (state.active) showHint(); }); // al abrir la sección (showcase.js)

  // arrastrar en horizontal gira (vuelta completa); cada 4 px un ángulo de 1°
  let dragX = null, acc = 0;
  canvas.addEventListener('pointerdown', (e) => { if (state.active && !fixed() && e.button === 0) { hideHint(); clearInterval(glide); dragX = e.clientX; acc = state.angle; } });
  addEventListener('pointermove', (e) => {
    if (!state.active || dragX === null) return;
    acc -= (e.clientX - dragX) * 0.25; // arrastrar a la derecha: la cámara se mueve a la izquierda (ángulo menor)
    dragX = e.clientX;
    acc = ((acc % 360) + 360) % 360;
    if (nearest(acc) !== state.angle) showFrame(acc);
  });
  addEventListener('pointerup', () => { if (dragX !== null) glideTo(nearest(state.want, KEYS)); dragX = null; });
  // Flechas: giro continuo como el arrastre (60°/s, cuadro a cuadro con requestAnimationFrame) mientras la tecla esté
  // presionada; una pulsación corta recorre al menos 9° (tres fotos) de forma fluida. Al soltar se detiene en la foto
  // más cercana. Se ignora la repetición automática del teclado.
  const KEY_SPEED = 60, KEY_MIN = 9;
  let keyDir = 0, keyHeld = false, keyAcc = 0, keyStart = 0, keyLast = 0, keyRaf = 0;
  function keyLoop(t) {
    const dt = Math.min(0.05, (t - keyLast) / 1000); keyLast = t;
    keyAcc += keyDir * KEY_SPEED * dt;
    const moved = Math.abs(keyAcc - keyStart);
    if (nearest(((keyAcc % 360) + 360) % 360) !== state.angle) showFrame(((keyAcc % 360) + 360) % 360);
    if (keyHeld || moved < KEY_MIN) { keyRaf = requestAnimationFrame(keyLoop); return; }
    keyRaf = 0; keyDir = 0; showFrame(nearest(((keyAcc % 360) + 360) % 360, KEYS));
  }
  addEventListener('keydown', (e) => {
    if (!state.active || fixed() || (e.code !== 'ArrowLeft' && e.code !== 'ArrowRight')) return;
    e.preventDefault();
    if (e.repeat) return;
    hideHint(); clearInterval(glide); glide = null;
    const dir = e.code === 'ArrowLeft' ? 1 : -1;
    keyHeld = true;
    if (!keyRaf || dir !== keyDir) { keyAcc = state.angle; keyStart = keyAcc; }
    keyDir = dir;
    if (!keyRaf) { keyLast = performance.now(); keyRaf = requestAnimationFrame(keyLoop); }
  });
  addEventListener('keyup', (e) => {
    if ((e.code === 'ArrowLeft' && keyDir === 1) || (e.code === 'ArrowRight' && keyDir === -1)) keyHeld = false;
  });
  addEventListener('blur', () => { keyHeld = false; });
  // al volver a Inicio con la órbita ya abierta, regresa a su toma fija
  addEventListener('almar:seccion', () => { if (state.active && fixed()) { clearInterval(glide); glide = null; showFrame(INICIO); } });

  return {
    get active() { return state.active; },
    state,
    layout,
    enter() {
      state.active = true;
      onEnter?.();
      document.body.classList.add('real');
      layout();
      if (fixed()) state.want = INICIO; // la descarga empieza por la toma de Inicio
      preload();
      showFrame(fixed() ? INICIO : state.angle);
      showHint();
    },
    leave() {
      hideHint();
      state.active = false;
      document.body.classList.remove('real');
      canvas.style.cssText = '';
      onLeave?.();
    },
    // pasada 1: IFC como máscara de profundidad (transparente); pasada 2: solo los prismas (capa 1) sobre esa profundidad
    render() {
      renderer.setClearColor(0x000000, 0);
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
      placePois();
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
