// Zoom sobre una imagen en su mismo sitio (planos). La caja puede ser más baja que la imagen (planos altos mostrados al
// ancho disponible, sin deformarlos): entonces la rueda del mouse baja y sube por el plano, y Ctrl + rueda acerca hacia el
// punto señalado. Si la imagen cabe entera en la caja, la rueda acerca directamente. También: pellizco, arrastrar para
// moverse, doble clic para acercar o volver, y los botones + − ↺. La imagen no se sale de la caja ni deja huecos.
// Fluidez (15-dic-2026, pedido del usuario: "es brusco"): rueda, botones y doble clic fijan un destino y la imagen llega a
// él con una curva suave, cuadro a cuadro; arrastrar y pellizcar siguen al dedo sin retraso.
const MAX = 6;
const SUAVE = 0.11; // segundos que tarda en recorrer ~63 % del camino al destino

export function zoomable(img) {
  const caja = document.createElement('div');
  caja.className = 'zoom-caja';
  img.replaceWith(caja);
  caja.append(img);
  caja.insertAdjacentHTML('beforeend', `<div class="zoom-ctl">
    <button type="button" data-z="1" aria-label="Acercar">+</button><button type="button" data-z="-1" aria-label="Alejar">−</button>
    <button type="button" data-z="0" aria-label="Ver completo">↺</button></div>`);
  const meta = { s: 1, x: 0, y: 0 }, ver = { s: 1, x: 0, y: 0 }; // destino y lo que se ve
  // tamaño de la imagen sin zoom (el de su caja de diseño, sin la transformación) y de la caja
  const medidas = () => [caja.clientWidth, caja.clientHeight, img.offsetWidth, img.offsetHeight];
  const ajusta = (p, caja1, img1) => (img1 <= caja1 ? (caja1 - img1) / 2 : Math.min(0, Math.max(caja1 - img1, p)));
  const limitar = () => {
    const [w, h, iw, ih] = medidas();
    meta.x = ajusta(meta.x, w, iw * meta.s); meta.y = ajusta(meta.y, h, ih * meta.s);
    caja.classList.toggle('ampliado', meta.s > 1 || ih > h + 1);
  };
  const pintar = () => { img.style.transform = `translate(${ver.x}px,${ver.y}px) scale(${ver.s})`; };
  // animación hacia el destino; mientras se mueve la imagen va en su propia capa (will-change) y al llegar se suelta,
  // para que el navegador la vuelva a dibujar nítida a la escala final
  let anim = 0, ultimo = 0;
  const paso = (t) => {
    const dt = Math.min(0.05, (t - (ultimo || t)) / 1000); ultimo = t;
    const k = 1 - Math.exp(-dt / SUAVE);
    for (const c of ['s', 'x', 'y']) ver[c] += (meta[c] - ver[c]) * k;
    const llego = Math.abs(meta.s - ver.s) < 0.001 && Math.abs(meta.x - ver.x) < 0.3 && Math.abs(meta.y - ver.y) < 0.3;
    if (llego) Object.assign(ver, meta);
    pintar();
    if (llego) { anim = 0; ultimo = 0; img.style.willChange = ''; } else anim = requestAnimationFrame(paso);
  };
  const animar = () => { limitar(); if (!anim) { img.style.willChange = 'transform'; anim = requestAnimationFrame(paso); } };
  const directo = () => { limitar(); cancelAnimationFrame(anim); anim = 0; ultimo = 0; Object.assign(ver, meta); pintar(); };
  // escala nueva alrededor de un punto de la caja (px desde su esquina), sobre el destino
  const zoomEn = (ns, px, py) => {
    ns = Math.min(MAX, Math.max(1, ns));
    meta.x = px - ((px - meta.x) * ns) / meta.s; meta.y = py - ((py - meta.y) * ns) / meta.s; meta.s = ns;
  };
  const punto = (e) => { const r = caja.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  caja.addEventListener('wheel', (e) => {
    e.preventDefault();
    const f = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? caja.clientHeight : 1; // líneas o páginas a píxeles
    const [, h, , ih] = medidas();
    if (!e.ctrlKey && ih * meta.s > h + 1) { meta.y -= e.deltaY * f; meta.x -= e.deltaX * f; } // plano más alto que la caja
    else zoomEn(meta.s * Math.exp(-e.deltaY * f * (e.ctrlKey ? 0.004 : 0.0015)), ...punto(e)); // Ctrl + rueda o pellizco del touchpad
    animar();
  }, { passive: false });
  caja.addEventListener('dblclick', (e) => {
    if (e.target.closest('.zoom-ctl')) return;
    zoomEn(meta.s > 1 ? 1 : 2.5, ...punto(e)); animar();
  });
  caja.querySelector('.zoom-ctl').addEventListener('click', (e) => {
    const z = Number(e.target.closest('[data-z]')?.dataset.z);
    if (Number.isNaN(z)) return;
    if (z === 0) Object.assign(meta, { s: 1, x: 0, y: 0 });
    else zoomEn(meta.s * (z > 0 ? 1.6 : 1 / 1.6), caja.clientWidth / 2, caja.clientHeight / 2);
    animar();
  });
  // arrastre y pellizco con eventos de puntero (mouse, dedo o lápiz): siguen al dedo sin animación
  const dedos = new Map();
  let antes = null;
  caja.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.zoom-ctl') || (!caja.classList.contains('ampliado') && e.pointerType !== 'touch')) return;
    dedos.set(e.pointerId, punto(e)); caja.setPointerCapture(e.pointerId); antes = null;
    Object.assign(meta, ver); // se agarra donde está, aunque venga animándose
  });
  caja.addEventListener('pointermove', (e) => {
    if (!dedos.has(e.pointerId)) return;
    dedos.set(e.pointerId, punto(e));
    const ps = [...dedos.values()];
    const c = ps.reduce((a, p) => [a[0] + p[0] / ps.length, a[1] + p[1] / ps.length], [0, 0]);
    const d = ps.length > 1 ? Math.hypot(ps[0][0] - ps[1][0], ps[0][1] - ps[1][1]) : 0;
    if (antes) {
      if (d && antes.d) zoomEn(meta.s * (d / antes.d), c[0], c[1]);
      meta.x += c[0] - antes.c[0]; meta.y += c[1] - antes.c[1];
      directo();
    }
    antes = { c, d };
  });
  const soltar = (e) => { dedos.delete(e.pointerId); antes = null; };
  caja.addEventListener('pointerup', soltar);
  caja.addEventListener('pointercancel', soltar);
  if (img.complete) directo(); else img.addEventListener('load', directo, { once: true });
  return { reiniciar: () => { Object.assign(meta, { s: 1, x: 0, y: 0 }); directo(); } };
}
