import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import apto from '../data/apto_materials.json';
import { makeMaterials, worldUV } from './materials.js';
import { loadIfcModel } from './towerIfc.js';

// Interior 3D del apartamento en una capa a pantalla completa (mismo marco que el visor 360, pano.js).
// Modelo: APTO_INDIVIDUAL.ifc (Revit 2025) -> IfcConvert -> tools/slab_finishes.mjs -> tools/apto_crop.mjs ->
// gltf-transform optimize (meshopt). Vista "casa de muñecas": todo lo que pasa de CUT metros se corta
// (cielo raso, cubierta y la parte alta de los muros) para ver los ambientes desde arriba.
const CUT = 2.4;
// muros y cielos rasos: revoque blanco (el IFC les deja el color de una sola capa del muro)
const WALL = /pintura|drywall|ladrillo|estuco|yeso|superboard|mamposteria|muro/i;

export function openInterior3d(title, url) {
  const box = document.createElement('div');
  box.className = 'pano';
  box.innerHTML = `
    <canvas></canvas>
    <div class="pano-head glass"><span>${title}</span><button class="pano-x" aria-label="Cerrar">×</button></div>
    <div class="pano-hint glass">cargando modelo…</div>`;
  document.body.appendChild(box);

  const canvas = box.querySelector('canvas'), hint = box.querySelector('.pano-hint');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.localClippingEnabled = true;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xeeeae3);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  const sun = new THREE.DirectionalLight(0xfff4e6, 1.2);
  sun.position.set(8, 20, 6);
  scene.add(sun);

  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 300);
  camera.position.set(-16, 22, 20);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * 0.47; // no baja del piso
  controls.minDistance = 4;
  controls.maxDistance = 60;

  const clip = new THREE.Plane(new THREE.Vector3(0, -1, 0), CUT);
  const mats = makeMaterials(renderer);
  const styles = Object.fromEntries(Object.entries(apto.styles).map(([k, v]) => [k, WALL.test(v) ? 'muro' : v]));
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const load = (u) => new Promise((ok, fail) => loader.load(u, ok, undefined, fail));
  const used = new Set();
  loadIfcModel(load, url, styles, mats, worldUV).then((model) => {
    model.traverse((o) => {
      if (!o.isMesh) return;
      // ventanas: vidrio claro (el oscuro de las fachadas tapa la vista desde adentro)
      if (o.material === mats.tower.glass) o.material = mats.tower.rail;
      (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { m.clippingPlanes = [clip]; m.side = THREE.DoubleSide; used.add(m); });
    });
    scene.add(model);
    const b = new THREE.Box3().setFromObject(model);
    controls.target.set(0, 0, 0);
    camera.position.set(-b.max.x * 1.3, 18, b.max.z * 0.9);
    hint.textContent = 'Arrastra para girar · rueda o pellizco para acercar';
  }).catch(() => { hint.textContent = 'No se pudo cargar el modelo'; });

  const resize = () => {
    renderer.setSize(box.clientWidth, box.clientHeight, false);
    camera.aspect = box.clientWidth / box.clientHeight;
    camera.updateProjectionMatrix();
  };
  let raf = 0;
  (function loop() {
    raf = requestAnimationFrame(loop);
    controls.update();
    renderer.render(scene, camera);
  })();
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  function close() {
    cancelAnimationFrame(raf);
    removeEventListener('resize', resize);
    removeEventListener('keydown', onKey);
    controls.dispose();
    scene.traverse((o) => o.geometry?.dispose());
    // todos los materiales de makeMaterials (cargan sus texturas aunque no se usen) y los del IFC
    const all = new Set(used);
    (function collect(o) { Object.values(o).forEach((v) => (v?.isMaterial ? all.add(v) : v && typeof v === 'object' && collect(v))); })(mats);
    all.forEach((m) => { ['map', 'normalMap', 'roughnessMap'].forEach((k) => m[k]?.dispose()); m.dispose(); });
    scene.environment.dispose();
    pmrem.dispose();
    renderer.dispose();
    box.remove();
  }
  addEventListener('resize', resize);
  addEventListener('keydown', onKey);
  box.querySelector('.pano-x').onclick = close;
  resize();
  return close;
}
