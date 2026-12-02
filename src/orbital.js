import * as THREE from 'three';

// Órbita realista: fondo = fotos renderizadas en Twinmotion (120 vistas cada 3°, ver public/orbital) con su fondo
// (cielo, mar y piso de la maqueta) reemplazado por el entorno real del vuelo de dron DJI_0682 del 2-dic-2026
// (public/orbital_entorno), y encima el IFC en vivo.
// El IFC no se ve: solo escribe profundidad (para que los edificios tapen los prismas) y los prismas de apartamentos se
// dibujan después, con la misma cámara de cada foto.
//
// Cámaras de Twinmotion (CAMARAS_ORBITALES_TM2025_2.csv) -> escena de la app. Sin rotación, solo desplazamiento:
//   x = X + 68.729,  y = Z + 40.710,  z = Y - 274.899   (el centro de la órbita es el pivote "Todas")
// La órbita es un círculo de R = 128.025 m alrededor de (X -62.971, Y 247.468); el ángulo 0 está al sur y crece al este;
// Z 32.909 m, inclinación -10°, 55.1° de campo vertical, 16:9.
const TM = { cx: -62.971, cy: 247.468, R: 128.025, z: 32.909, pitch: -10, fov: 55.1 }; // pitch -10 de Twinmotion; trim -1.1 = ajuste medido sobre la foto 000
const OFF = { x: 68.729, y: 40.710, z: -274.899 };
// Solo las fotos de Twinmotion, una cada 3° (entrega del 1-dic-2026), sin cuadros generados. En la entrega falta 99°
// y varias fotos repiten la vista de una anterior (Twinmotion no movió la cámara): esas se omiten, porque con la
// cámara de su nombre los prismas quedarían corridos. La 291 muestra en realidad la vista de 288°.
const REPETIDAS = new Set([9, 24, 27, 36, 39, 51, 57, 72, 87, 93, 102, 114, 123, 138, 153, 156, 162, 168, 177, 186, 201,
  216, 219, 228, 231, 243, 249, 264, 279, 282, 294, 306, 312, 327, 342, 348, 354, 357]);
// En public/orbital_entorno cada foto ya lleva el nombre de su ángulo real (la de 288° sale del archivo 291).
const FRAMES = [...Array(120).keys()].map((i) => i * 3).filter((a) => a !== 99 && a !== 291 && !REPETIDAS.has(a));
const VERSION = '20261202e'; // cambia con cada entrega de fotos: evita que el navegador muestre fotos viejas en caché
const url = (a) => `/orbital_entorno/ALMAR_ORBITAL_${String(a).padStart(3, '0')}.jpg?v=${VERSION}`;
const params = new URLSearchParams(location.search);

export function createOrbital({ renderer, scene, camera, canvas, onEnter, onLeave }) {
  const img = document.getElementById('orbimg');
  const info = document.getElementById('orbinfo');
  const D2R = THREE.MathUtils.degToRad;
  const state = { active: false, angle: 0, want: 0, trim: Number(params.get('trim') ?? -1.1), loaded: new Set(), started: false };
  // máscara de profundidad: invisible; con ?calib se ve el IFC en magenta translúcido para ajustar la alineación
  const mask = params.has('calib')
    ? new THREE.MeshBasicMaterial({ color: 0xff00ff, transparent: true, opacity: 0.35, depthWrite: true })
    : new THREE.MeshBasicMaterial({ colorWrite: false });

  const gap = (f, a) => Math.abs(((f - a + 540) % 360) - 180); // distancia angular
  const nearest = (a, list = FRAMES) => list.reduce((b, f) => (gap(f, a) < gap(b, a) ? f : b), list[0]);

  function poseFor(a) {
    const r = D2R(a), yaw = D2R(-90 - a), pitch = D2R(TM.pitch + state.trim);
    const pos = new THREE.Vector3(TM.cx + TM.R * Math.sin(r) + OFF.x, TM.z + OFF.y, TM.cy + TM.R * Math.cos(r) + OFF.z);
    const dir = new THREE.Vector3(Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch), Math.sin(yaw) * Math.cos(pitch));
    return { pos, dir };
  }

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
      const { pos, dir } = poseFor(f);
      camera.position.copy(pos);
      camera.up.set(0, 1, 0);
      camera.lookAt(pos.clone().add(dir));
    });
    info.textContent = `${f}° · arrastra o usa ← →` + (state.loaded.size < FRAMES.length ? ` · cargando ${state.loaded.size}/${FRAMES.length}` : '');
  }

  // la imagen y el lienzo comparten un rectángulo 16:9 que cubre toda la ventana (sin barras; se recortan los bordes
  // que sobran), para que coincidan píxel a píxel
  function layout() {
    const w = Math.max(innerWidth, innerHeight * 16 / 9), h = w * 9 / 16;
    const box = { left: `${(innerWidth - w) / 2}px`, top: `${(innerHeight - h) / 2}px`, width: `${w}px`, height: `${h}px` };
    Object.assign(canvas.style, { inset: 'auto', ...box });
    Object.assign(img.style, box);
    renderer.setSize(w, h, false);
    camera.aspect = 16 / 9;
    camera.fov = TM.fov;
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

  // Al soltar o con las flechas la vista pasa foto a foto hasta la de destino.
  const KEYS = FRAMES;
  let glide = null, glideTarget = 0;
  function glideTo(target) {
    clearInterval(glide);
    glideTarget = target;
    let i = KEYS.indexOf(nearest(state.want));
    const j = KEYS.indexOf(target), n = KEYS.length;
    glide = setInterval(() => {
      const d = ((j - i + n + n / 2) % n) - n / 2;
      if (Math.abs(d) < 1) { clearInterval(glide); glide = null; showFrame(target); return; }
      i = (i + Math.sign(d) + n) % n;
      showFrame(KEYS[i]);
    }, 60);
  }

  // arrastrar en horizontal gira; cada 4 px un ángulo de 1° (una foto nueva cada 12 px o más)
  let dragX = null, acc = 0;
  canvas.addEventListener('pointerdown', (e) => { if (state.active && e.button === 0) { clearInterval(glide); dragX = e.clientX; acc = state.angle; } });
  addEventListener('pointermove', (e) => {
    if (!state.active || dragX === null) return;
    acc -= (e.clientX - dragX) * 0.25; // arrastrar a la derecha: la cámara se mueve a la izquierda (ángulo menor)
    dragX = e.clientX;
    acc = ((acc % 360) + 360) % 360;
    if (nearest(acc) !== state.angle) showFrame(acc);
  });
  addEventListener('pointerup', () => { if (dragX !== null) glideTo(nearest(state.want, KEYS)); dragX = null; });
  addEventListener('keydown', (e) => {
    if (!state.active) return;
    // siguiente foto real a partir del ángulo pedido (o del destino, si ya se está deslizando): funciona aunque la foto
    // no haya llegado y permite encadenar varias pulsaciones
    const i = KEYS.indexOf(glide ? glideTarget : nearest(state.want, KEYS));
    if (e.code === 'ArrowLeft') glideTo(KEYS[(i + 1) % KEYS.length]);
    if (e.code === 'ArrowRight') glideTo(KEYS[(i - 1 + KEYS.length) % KEYS.length]);
  });

  return {
    get active() { return state.active; },
    state,
    layout,
    enter() {
      state.active = true;
      onEnter?.();
      document.body.classList.add('real');
      layout();
      preload();
      showFrame(state.angle);
    },
    leave() {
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
    },
  };
}
