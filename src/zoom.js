// Zoom sobre una imagen en su mismo sitio (planos). La caja puede ser más baja que la imagen (planos altos mostrados al
// ancho disponible, sin deformarlos): entonces la rueda del mouse baja y sube por el plano, y Ctrl + rueda acerca hacia el
// punto señalado. Si la imagen cabe entera en la caja, la rueda acerca directamente. También: pellizco, arrastrar para
// moverse, doble clic para acercar o volver, y los botones + − ↺. La imagen no se sale de la caja ni deja huecos.
const MAX = 6;

export function zoomable(img) {
  const caja = document.createElement('div');
  caja.className = 'zoom-caja';
  img.replaceWith(caja);
  caja.append(img);
  caja.insertAdjacentHTML('beforeend', `<div class="zoom-ctl">
    <button type="button" data-z="1" aria-label="Acercar">+</button><button type="button" data-z="-1" aria-label="Alejar">−</button>
    <button type="button" data-z="0" aria-label="Ver completo">↺</button></div>`);
  let s = 1, x = 0, y = 0;
  // tamaño de la imagen sin zoom (el de su caja de diseño, sin la transformación) y de la caja
  const medidas = () => [caja.clientWidth, caja.clientHeight, img.offsetWidth, img.offsetHeight];
  const ajusta = (p, caja1, img1) => (img1 <= caja1 ? (caja1 - img1) / 2 : Math.min(0, Math.max(caja1 - img1, p)));
  const aplicar = () => {
    const [w, h, iw, ih] = medidas();
    x = ajusta(x, w, iw * s); y = ajusta(y, h, ih * s);
    img.style.transform = `translate(${x}px,${y}px) scale(${s})`;
    caja.classList.toggle('ampliado', s > 1 || ih > h + 1);
  };
  // escala nueva alrededor de un punto de la caja (px desde su esquina)
  const zoomEn = (ns, px, py) => {
    ns = Math.min(MAX, Math.max(1, ns));
    x = px - ((px - x) * ns) / s; y = py - ((py - y) * ns) / s; s = ns;
    aplicar();
  };
  const punto = (e) => { const r = caja.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  caja.addEventListener('wheel', (e) => {
    e.preventDefault();
    const [, h, , ih] = medidas();
    if (!e.ctrlKey && ih * s > h + 1) { y -= e.deltaY; x -= e.deltaX; aplicar(); } // plano más alto que la caja: recorrerlo
    else zoomEn(s * Math.exp(-e.deltaY * (e.ctrlKey ? 0.004 : 0.0015)), ...punto(e)); // Ctrl + rueda (o pellizco del touchpad)
  }, { passive: false });
  caja.addEventListener('dblclick', (e) => { if (!e.target.closest('.zoom-ctl')) zoomEn(s > 1 ? 1 : 2.5, ...punto(e)); });
  caja.querySelector('.zoom-ctl').addEventListener('click', (e) => {
    const z = Number(e.target.closest('[data-z]')?.dataset.z);
    if (Number.isNaN(z)) return;
    if (z === 0) { s = 1; x = 0; y = 0; aplicar(); return; }
    zoomEn(s * (z > 0 ? 1.6 : 1 / 1.6), caja.clientWidth / 2, caja.clientHeight / 2);
  });
  // arrastre y pellizco con eventos de puntero (mouse, dedo o lápiz)
  const dedos = new Map();
  let antes = null;
  caja.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.zoom-ctl') || (!caja.classList.contains('ampliado') && e.pointerType !== 'touch')) return;
    dedos.set(e.pointerId, punto(e)); caja.setPointerCapture(e.pointerId); antes = null;
  });
  caja.addEventListener('pointermove', (e) => {
    if (!dedos.has(e.pointerId)) return;
    dedos.set(e.pointerId, punto(e));
    const ps = [...dedos.values()];
    const c = ps.reduce((a, p) => [a[0] + p[0] / ps.length, a[1] + p[1] / ps.length], [0, 0]);
    const d = ps.length > 1 ? Math.hypot(ps[0][0] - ps[1][0], ps[0][1] - ps[1][1]) : 0;
    if (antes) {
      if (d && antes.d) zoomEn(s * (d / antes.d), c[0], c[1]);
      x += c[0] - antes.c[0]; y += c[1] - antes.c[1]; aplicar();
    }
    antes = { c, d };
  });
  const soltar = (e) => { dedos.delete(e.pointerId); antes = null; };
  caja.addEventListener('pointerup', soltar);
  caja.addEventListener('pointercancel', soltar);
  if (img.complete) aplicar(); else img.addEventListener('load', aplicar, { once: true });
  return { reiniciar: () => { s = 1; x = 0; y = 0; aplicar(); } };
}
