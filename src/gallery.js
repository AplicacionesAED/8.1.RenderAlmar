// Galeria de fotos fijas (renders planos) en una capa a pantalla completa, con el mismo marco del visor 360 (pano.js).
// Las miniaturas y las flechas del teclado cambian de foto. Escape o "×" cierran.
export function openGallery(title, items, start = 0) {
  const box = document.createElement('div');
  box.className = 'pano';
  box.innerHTML = `
    <img class="pano-foto" alt="">
    <div class="pano-head glass"><span></span><button class="pano-x" aria-label="Cerrar">×</button></div>
    <div class="pano-thumbs glass">${items.map((it, i) => `<button data-i="${i}" title="${it.nombre}"><img src="${it.mini}" alt="${it.nombre}"></button>`).join('')}</div>`;
  document.body.appendChild(box);

  const img = box.querySelector('.pano-foto'), head = box.querySelector('.pano-head span');
  let current = start;
  function show(i) {
    current = (i + items.length) % items.length;
    img.src = items[current].foto;
    img.alt = items[current].nombre;
    head.textContent = `${title} · ${items[current].nombre}`;
    box.querySelectorAll('.pano-thumbs button').forEach((b) => b.classList.toggle('on', Number(b.dataset.i) === current));
  }
  const onKey = (e) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowRight') show(current + 1);
    else if (e.key === 'ArrowLeft') show(current - 1);
  };
  function close() {
    removeEventListener('keydown', onKey);
    box.remove();
  }

  addEventListener('keydown', onKey);
  box.querySelector('.pano-x').onclick = close;
  box.querySelectorAll('.pano-thumbs button').forEach((b) => { b.onclick = () => show(Number(b.dataset.i)); });
  show(start);
  return close;
}
