import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import topRoles from '../data/top_roles.json';
import almar from '../data/almar_units.json';
import { createUnits, STATUS } from './units.js';
import { createOrbital } from './orbital.js';
import { createShowcase } from './showcase.js';
import { iniciarRevision } from './revision.js';

// Solo la órbita realista (el modo "Modelo 3D" se quitó el 13-dic-2026, pedido del usuario): las fotos de fondo las pinta
// orbital.js y aquí queda la escena 3D mínima que va encima. Los IFC no se ven: solo escriben profundidad para que los
// edificios tapen los prismas de apartamentos (units.js), que se dibujan después con la cámara de cada foto. Por eso los
// modelos se cargan sin materiales ni texturas, y la escena se redibuja solo cuando algo cambia.

const canvas = document.getElementById('c');
// Profundidad logarítmica: la geometría del IFC tiene caras casi coincidentes (muros sobre losas, capas de acabado) que
// con profundidad lineal parpadean (z-fighting).
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, logarithmicDepthBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, 1, 0.5, 5000);
camera.layers.enable(1); // capa 1: prismas de apartamentos

// Unidades en vivo de HubSpot (server.js, /api/unidades) mientras cargan los modelos. Si no responde en 4 s o falla, se
// queda la copia de data/almar_units.json. Se reemplaza la lista en el mismo objeto que importan units.js y showcase.js.
const vivo = fetch('/api/unidades', { signal: AbortSignal.timeout(4000) })
  .then((r) => (r.ok ? r.json() : null)).then((d) => (Array.isArray(d?.unidades) && d.unidades.length ? d.unidades : null))
  .catch(() => null);

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const load = (u) => new Promise((res, rej) => loader.load(u, res, undefined, rej));
const PARTS = ['walls', 'slabs', 'doors', 'windows', 'members', 'stairs'];
const tower = async (base) => {
  const g = new THREE.Group();
  (await Promise.all(PARTS.map((p) => load(`${base}/${p}.glb`)))).forEach((x) => g.add(x.scene));
  return g;
};
// Implantación, Torre 2 (Lote 21), portería y Torre 1 (Lote 16): los GLB vienen con --model-offset (vértices cerca de cero)
const [topG, l21, portG, l16] = await Promise.all([load('/models/top_opt.glb'), tower('/models/l21'), load('/models/port_ifc.glb'), tower('/models/l16')]);
const top = topG.scene, port = portG.scene;

// Implantación: el Lote 16 tiene 3 losas superpuestas como prado; queda una sola (como antes)
const earth = [];
let lawns = 0;
top.traverse((o) => {
  if (!o.isMesh) return;
  const role = topRoles[o.name] ?? topRoles[o.parent?.name];
  if (role === 'lawn' && lawns++ > 0) o.visible = false;
  else if (role === 'earth' || role === 'lawn' || role === 'road' || role === 'parking' || role === 'paving') earth.push(o);
});
scene.add(top, l21, port, l16);
scene.updateMatrixWorld(true);

// Torre 3 (futura, sin modelo propio): copia de la Torre 1 con la misma orientación, más allá de la calle y en la misma
// alineación que las otras (eje a 78° y la misma separación que hay de la Torre 1 a la Torre 2), apoyada en el terreno.
// En la foto la Torre 3 sí existe: su profundidad tapa los prismas que quedan detrás.
{
  const box21 = new THREE.Box3().setFromObject(l21).expandByScalar(3), box16 = new THREE.Box3().setFromObject(l16).expandByScalar(3);
  const c1 = box16.getCenter(new THREE.Vector3()), c2 = box21.getCenter(new THREE.Vector3());
  const a = THREE.MathUtils.degToRad(78), wx = -Math.sin(a), wz = Math.cos(a);
  const dw = (c2.x - c1.x) * wx + (c2.z - c1.z) * wz;
  const x = c2.x + dw * wx, z = c2.z + dw * wz;
  const hit = new THREE.Raycaster(new THREE.Vector3(x, 200, z), new THREE.Vector3(0, -1, 0)).intersectObjects(earth, false)[0];
  const base3 = hit ? hit.point.y : box21.min.y + 3;
  const t3 = l16.clone(true);
  t3.position.set(x - c1.x, base3 - (box16.min.y + 3), z - c1.z);
  scene.add(t3);
}

// Redibujo bajo demanda: tras cualquier interacción o cambio de foto se dibuja durante medio segundo
let busyUntil = 0;
const invalidate = () => { busyUntil = performance.now() + 500; };
for (const ev of ['pointermove', 'pointerdown', 'pointerup', 'keydown', 'keyup', 'click', 'wheel', 'resize']) addEventListener(ev, invalidate, { passive: true });

const enVivo = await vivo;
// un estado de HubSpot que la página no conoce se muestra como No Disponible (no se ofrece por error)
if (enVivo) almar.unidades.splice(0, almar.unidades.length, ...enVivo.map((u) => (STATUS[u.s] ? u : { ...u, s: 'No Disponible' })));
const units = createUnits({ scene, camera, canvas });
let customLayout = null; // la órbita fija su propio rectángulo con la proporción de las fotos
const orbital = createOrbital({
  renderer, scene, camera, canvas, invalidate, units,
  onEnter() { customLayout = orbital.layout; },
  onLeave() { customLayout = null; },
});
function resize() {
  if (customLayout) { customLayout(); return; }
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

let started = false;
function setMode() { // la barra lateral la llama al cambiar de sección: siempre la órbita realista
  if (started) return;
  started = true;
  document.body.classList.add('orbit', 'units');
  units.setActive(true);
  orbital.enter();
}

function frame(now) {
  requestAnimationFrame(frame);
  if (document.body.classList.contains('int-open')) return; // interior 360 abierto: la órbita queda tapada, en pausa
  if (orbital.tick(now) || now < busyUntil) orbital.render();
}
createShowcase({ setMode, units });
document.getElementById('load').style.opacity = 0;
setTimeout(() => document.getElementById('load').remove(), 700);
window.__scene = { THREE, scene, camera, renderer, setMode, towers: { t1: l16, t2: l21 }, orbital };
requestAnimationFrame(frame);
iniciarRevision({ exterior: orbital.revision }); // observaciones de revisión: solo con enlace de revisor (revision.js)

// Medición en equipos reales: abrir con ?fps para ver fluidez, carga y carga gráfica en pantalla.
if (new URLSearchParams(location.search).has('fps')) {
  const box = Object.assign(document.createElement('div'), { className: 'glass' });
  box.style.cssText = 'position:fixed;left:8px;top:8px;z-index:40;padding:6px 10px;font:12px/1.4 monospace;white-space:pre;pointer-events:none';
  document.body.append(box);
  const gl = renderer.getContext(), dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'GPU no disponible';
  const loadS = (performance.now() / 1000).toFixed(1);
  let n = 0, worst = 0, last = performance.now(), start = last;
  (function tick() {
    const now = performance.now();
    worst = Math.max(worst, now - last); last = now; n++;
    if (now - start >= 1000) {
      const { triangles, calls } = renderer.info.render;
      box.textContent = `${(n * 1000 / (now - start)).toFixed(0)} fps · peor ${worst.toFixed(0)} ms\n`
        + `carga ${loadS} s · fotos ${orbital.tier}\n`
        + `${renderer.domElement.width}×${renderer.domElement.height} px · ${(triangles / 1e6).toFixed(2)} M tri · ${calls} llamadas\n${gpu}`;
      n = 0; worst = 0; start = now;
    }
    requestAnimationFrame(tick);
  })();
}
