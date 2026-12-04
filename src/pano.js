import * as THREE from 'three';

// Visor de panoramas 360 (imagenes equirectangulares 2:1) en una capa a pantalla completa.
// Arrastrar gira la vista, la rueda cambia el zoom y las miniaturas cambian de ambiente. Escape o "×" cierran.
// Recorrido: los "saltos" de cada ambiente (data/almar_interiores.json) son puntos en el piso; al hacer clic la vista
// gira hacia el punto y avanza, y la foto del destino aparece fundida, mirando hacia donde se caminaba.
export function openPano(title, items, start = 0) {
  const box = document.createElement('div');
  box.className = 'pano';
  box.innerHTML = `
    <canvas></canvas>
    <div class="pano-spots"></div>
    <div class="pano-head glass"><span>${title}</span><button class="pano-x" aria-label="Cerrar">×</button></div>
    <div class="pano-thumbs glass">${items.map((it, i) => `<button data-i="${i}" title="${it.nombre}"><img src="${it.mini}" alt="${it.nombre}"></button>`).join('')}</div>
    <div class="pano-hint glass">Arrastra para mirar · clic en los círculos del piso para caminar</div>`;
  document.body.appendChild(box);

  const canvas = box.querySelector('canvas');
  const spotsEl = box.querySelector('.pano-spots');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(75, 1, 0.1, 1100);
  const mat = new THREE.MeshBasicMaterial({ color: 0x222222 });
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(500, 64, 40).scale(-1, 1, 1), mat)); // vista desde adentro
  // esfera de la foto de destino durante el paso de un ambiente a otro (encima, se funde de 0 a 1)
  const fadeMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthTest: false });
  const fade = new THREE.Mesh(new THREE.SphereGeometry(450, 64, 40).scale(-1, 1, 1), fadeMat);
  fade.visible = false;
  fade.renderOrder = 1;
  scene.add(fade);

  // punto (u, v) de la foto: dirección en la esfera y giro de cámara que lo deja al centro
  const dirOf = (u, v) => {
    const phi = u * 2 * Math.PI, th = v * Math.PI;
    return new THREE.Vector3(Math.cos(phi) * Math.sin(th), Math.cos(th), Math.sin(phi) * Math.sin(th));
  };
  const yawOf = (u) => 1.5 * Math.PI - 2 * Math.PI * u;
  const wrap = (a) => ((a % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI) - Math.PI; // a (-π, π]

  // arranca mirando al centro de la imagen: asi la costura izquierda-derecha queda a las espaldas; algo inclinada hacia
  // abajo para que se vean los puntos del piso
  const PITCH0 = -0.25;
  let yaw = Math.PI / 2, pitch = PITCH0, dirty = true, raf = 0, drag = null, current = -1, busy = false;
  const loader = new THREE.TextureLoader();
  const cache = new Map();
  const texOf = (i) => cache.get(i) ?? cache.set(i, new Promise((ok) => loader.load(items[i].foto, (t) => {
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    ok(t);
  }))).get(i);

  function showSpots(i) {
    spotsEl.innerHTML = (items[i].saltos ?? []).map((s, k) =>
      `<button class="pano-spot" data-k="${k}" title="Ir a ${s.txt}"><i></i><span>${s.txt}</span></button>`).join('');
    spotsEl.querySelectorAll('.pano-spot').forEach((b) => { b.onclick = () => walk(items[i].saltos[Number(b.dataset.k)]); });
    dirty = true;
  }
  function setPano(i) {
    current = i;
    box.querySelectorAll('.pano-thumbs button').forEach((b) => b.classList.toggle('on', Number(b.dataset.i) === i));
    showSpots(i);
    texOf(i).then((t) => { if (current === i) { mat.map = t; mat.color.set(0xffffff); mat.needsUpdate = true; dirty = true; } });
  }

  // anima de 0 a 1 en ms milisegundos (suavizado)
  const tween = (ms, step) => new Promise((ok) => {
    const t0 = performance.now();
    (function f(now) {
      const k = Math.min(1, (now - t0) / ms), e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
      step(e); dirty = true;
      if (k < 1) requestAnimationFrame(f); else ok();
    })(t0);
  });
  async function walk(s) {
    if (busy) return;
    busy = true;
    spotsEl.hidden = true;
    const tex = texOf(s.a);
    // 1) gira hacia el punto y avanza (se cierra el campo de vista)
    const y0 = yaw, dy = wrap(yawOf(s.u) - yaw), p0 = pitch, f0 = camera.fov;
    await tween(550, (e) => { yaw = y0 + dy * e; pitch = p0 + (PITCH0 - p0) * e; camera.fov = f0 + (50 - f0) * e; camera.updateProjectionMatrix(); });
    // 2) la foto del destino aparece girada para que su "mira" quede al frente, y se abre el campo de vista
    const t = await tex;
    const r = yaw - yawOf(s.mira);
    fadeMat.map = t; fadeMat.needsUpdate = true; fade.rotation.y = r; fade.visible = true;
    await tween(500, (e) => { fadeMat.opacity = e; camera.fov = 50 + 25 * e; camera.updateProjectionMatrix(); });
    yaw -= r; // misma vista, ahora con la esfera principal sin girar
    setPano(s.a);
    mat.map = t; mat.color.set(0xffffff); mat.needsUpdate = true;
    fade.visible = false; fadeMat.opacity = 0;
    spotsEl.hidden = false;
    busy = false;
  }

  // ubica los puntos del ambiente en pantalla; se ocultan si quedan detrás de la cámara
  const v = new THREE.Vector3();
  function placeSpots() {
    const list = items[current]?.saltos ?? [];
    spotsEl.querySelectorAll('.pano-spot').forEach((b, k) => {
      v.copy(dirOf(list[k].u, list[k].v)).multiplyScalar(400).project(camera);
      const on = v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1;
      b.style.display = on ? '' : 'none';
      if (on) b.style.transform = `translate(${(v.x + 1) / 2 * box.clientWidth}px,${(1 - v.y) / 2 * box.clientHeight}px) translate(-50%,-50%)`;
    });
  }

  const resize = () => {
    renderer.setSize(box.clientWidth, box.clientHeight, false);
    camera.aspect = box.clientWidth / box.clientHeight;
    camera.updateProjectionMatrix();
    dirty = true;
  };
  const onDown = (e) => { drag = [e.clientX, e.clientY]; canvas.setPointerCapture(e.pointerId); };
  const onMove = (e) => {
    if (!drag || busy) return;
    const k = (camera.fov / 75) * 0.0045;
    yaw += (e.clientX - drag[0]) * k;
    pitch = THREE.MathUtils.clamp(pitch + (e.clientY - drag[1]) * k, -1.45, 1.45);
    drag = [e.clientX, e.clientY];
    dirty = true;
  };
  const onUp = () => { drag = null; };
  const onWheel = (e) => {
    if (!busy) {
      camera.fov = THREE.MathUtils.clamp(camera.fov + e.deltaY * 0.04, 30, 100);
      camera.updateProjectionMatrix();
      dirty = true;
    }
    e.preventDefault();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  function close() {
    cancelAnimationFrame(raf);
    removeEventListener('resize', resize);
    removeEventListener('keydown', onKey);
    cache.forEach((p) => p.then((t) => t.dispose()));
    mat.dispose();
    fadeMat.dispose();
    renderer.dispose();
    box.remove();
  }

  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  addEventListener('resize', resize);
  addEventListener('keydown', onKey);
  box.querySelector('.pano-x').onclick = close;
  box.querySelectorAll('.pano-thumbs button').forEach((b) => { b.onclick = () => { if (!busy) setPano(Number(b.dataset.i)); }; });

  (function loop() {
    raf = requestAnimationFrame(loop);
    if (!dirty) return;
    dirty = false;
    camera.rotation.set(pitch, yaw, 0, 'YXZ'); // arrastrar mueve la imagen con el cursor
    renderer.render(scene, camera);
    placeSpots();
  })();
  resize();
  setPano(start);
  return close;
}
