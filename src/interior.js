// Recorrido 360 del interior de un apartamento, en una capa a pantalla completa. Es el visor de RENDER_360_APTO
// (web/index.html) solo con la vista realista y los puntos para caminar: sin modo Blender, sin comparar y sin edición.
// Datos por apartamento en public/interiores/<apto>/: tomas.json (puntos de cámara en coordenadas del modelo, saltos y
// marcas de las puertas) y una foto equirectangular por toma (<id>.jpg, 4096 x 2048). Nada se descarga hasta abrir el
// apartamento; al llegar a una toma se descargan en segundo plano las vecinas, para que caminar sea inmediato.
// Apartamentos con interior: los de data/interiores.json (clave torre-número, como en units.js).
import INTERIORES from '../data/interiores.json';

const RAD = Math.PI / 180;
export const interiorOf = (t, n) => INTERIORES[`${t}-${n}`] ?? null;

const VS = 'attribute vec2 p; varying vec2 s; void main(){ s = p; gl_Position = vec4(p, 0., 1.); }';
// La foto lleva mipmaps (versiones reducidas) para que los detalles finos no titilen al girar. En la costura del 360 la
// coordenada salta de 1 a 0 y la GPU elegiría la versión más chica (una línea borrosa): con GL_EXT_shader_texture_lod
// se le pasa el gradiente sin ese salto. Sin la extensión se usa el filtrado normal.
const FS_BODY = `varying vec2 s; uniform sampler2D a; uniform vec3 f, r, u; uniform vec2 t; uniform float mira;
void main(){
  vec3 d = normalize(f + r * s.x * t.x + u * s.y * t.y);
  float az = atan(d.y, d.x), el = asin(clamp(d.z, -1., 1.));
  float x = .5 - (az - mira) / 6.2831853;
  vec2 uv = vec2(fract(x), .5 - el / 3.14159265);
  LEER
}`;
const FS_LOD = `#extension GL_EXT_shader_texture_lod : enable
#extension GL_OES_standard_derivatives : enable
precision highp float;
${FS_BODY.replace('LEER', `float gx = dFdx(x), gy = dFdy(x);
  gx -= floor(gx + .5); gy -= floor(gy + .5); // sin el salto de la costura
  gl_FragColor = texture2DGradEXT(a, uv, vec2(gx, dFdx(uv.y)), vec2(gy, dFdy(uv.y)));`)}`;
const FS_SIMPLE = `precision highp float;\n${FS_BODY.replace('LEER', 'gl_FragColor = texture2D(a, uv);')}`;
// Límite de mirada: el pase realista ondula piso y techo cerca de los polos del 360; el borde de la pantalla no pasa de
// 60° hacia arriba ni de 80° hacia abajo (como en el visor original)
const LIM_ARRIBA = 60 * RAD, LIM_ABAJO = 80 * RAD;

export function openInterior(title, info) {
  const base = `/interiores/${info.apto}`;
  const box = document.createElement('div');
  box.className = 'int360';
  box.innerHTML = `
    <canvas></canvas>
    <svg class="int-puntos"></svg>
    <div class="int-etiqueta"></div>
    <div class="int-cab int-panel"><b>${title}</b><span class="int-sub">cargando…</span></div>
    <button class="int-x int-panel" type="button" aria-label="Cerrar">×</button>`;
  document.body.appendChild(box);
  const cv = box.querySelector('canvas'), svg = box.querySelector('.int-puntos'), et = box.querySelector('.int-etiqueta');
  const sub = box.querySelector('.int-sub');

  document.body.classList.add('int-open'); // la órbita de fondo queda en pausa (main.js, orbital.js)
  const gl = cv.getContext('webgl', { antialias: true });
  const LOD = !!(gl.getExtension('EXT_shader_texture_lod') && gl.getExtension('OES_standard_derivatives'));
  const ANISO = gl.getExtension('EXT_texture_filter_anisotropic');
  const sh = (tipo, src) => { const o = gl.createShader(tipo); gl.shaderSource(o, src); gl.compileShader(o); return o; };
  const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, LOD ? FS_LOD : FS_SIMPLE));
  gl.linkProgram(pr); gl.useProgram(pr);
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const lp = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(lp); gl.vertexAttribPointer(lp, 2, gl.FLOAT, false, 0, 0);
  const U = (n) => gl.getUniformLocation(pr, n);
  const tex = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([30, 28, 24, 255]));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  if (ANISO) gl.texParameterf(gl.TEXTURE_2D, ANISO.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(ANISO.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.uniform1i(U('a'), 0);

  // fotos: decodificadas fuera del hilo principal; las de las tomas vecinas se traen por adelantado
  const fotos = new Map(); // id -> Promise<ImageBitmap>
  const foto = (id) => {
    if (!fotos.has(id)) fotos.set(id, fetch(`${base}/${id}.jpg`).then((r) => r.blob()).then((b) => createImageBitmap(b)));
    return fotos.get(id);
  };

  let tomas = [], actual = null, az = 0, el = -0.12, fov = 95, sucio = true, raf = 0, cerrado = false, yendo = false;
  const ejes = () => {
    const f = [Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el)], r = [Math.sin(az), -Math.cos(az), 0];
    const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
    return { f, r, u };
  };
  const limEl = (v) => { const h = fov * RAD / 2; return Math.max(-Math.max(0, LIM_ABAJO - h), Math.min(Math.max(0, LIM_ARRIBA - h), v)); };

  function dibujar() {
    raf = requestAnimationFrame(dibujar);
    if (!sucio || !actual) return; sucio = false;
    const w = cv.clientWidth, h = cv.clientHeight, dpr = Math.min(devicePixelRatio, 1.5); // con mipmaps no hace falta más
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    gl.viewport(0, 0, cv.width, cv.height);
    const ty = Math.tan(fov * RAD / 2), tx = ty * w / h, e = ejes();
    gl.uniform3fv(U('f'), e.f); gl.uniform3fv(U('r'), e.r); gl.uniform3fv(U('u'), e.u); gl.uniform2f(U('t'), tx, ty);
    gl.uniform1f(U('mira'), actual.mira * RAD);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    // puntos para caminar: un aro de 0,35 m sobre el piso (cámara a 1,70 m), en la puerta o vano por donde se pasa
    // (marcas de la toma) o, si no hay, en la cámara de destino; proyectado con la misma cámara
    const pant = (d) => {
      const z = d[0] * e.f[0] + d[1] * e.f[1] + d[2] * e.f[2]; if (z < 0.05) return null;
      const x = d[0] * e.r[0] + d[1] * e.r[1], y = d[0] * e.u[0] + d[1] * e.u[1] + d[2] * e.u[2];
      return [(x / z / tx + 1) / 2 * w, (1 - y / z / ty) / 2 * h];
    };
    svg.querySelectorAll('.int-aro').forEach((g) => {
      const o = tomas.find((t) => t.id === g.dataset.id), m = (actual.marcas || {})[o.id] || o.p;
      const cx = m[0] - actual.p[0], cy = m[1] - actual.p[1], pts = [];
      for (let k = 0; k < 40; k++) { const a = k / 40 * 2 * Math.PI, q = pant([cx + 0.35 * Math.cos(a), cy + 0.35 * Math.sin(a), -1.70]); if (!q) { pts.length = 0; break; } pts.push(q); }
      const ve = pts.length && pts.some((q) => q[0] > -50 && q[0] < w + 50 && q[1] > -50 && q[1] < h + 50);
      g.style.display = ve ? '' : 'none';
      if (ve) {
        g.setAttribute('points', pts.map((q) => q[0].toFixed(1) + ',' + q[1].toFixed(1)).join(' '));
        g.dataset.x = Math.min(...pts.map((q) => q[0])) / 2 + Math.max(...pts.map((q) => q[0])) / 2;
        g.dataset.y = Math.min(...pts.map((q) => q[1])) - 8;
      }
    });
  }

  async function ir(id) {
    const t = tomas.find((x) => x.id === id); if (!t || yendo) return;
    yendo = true;
    cv.style.opacity = 0;
    const [bmp] = await Promise.all([foto(id), new Promise((ok) => setTimeout(ok, 250))]); // fundido entre puntos
    if (cerrado) return;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
    gl.generateMipmap(gl.TEXTURE_2D); // 4096 x 2048: potencia de 2
    // vista fija de entrada: se entre de donde se entre, la toma abre mirando a su enfoque principal y con campo amplio
    actual = t; az = (t.vista ?? t.mira) * RAD; el = -0.12; fov = 95;
    sub.textContent = t.nombre;
    et.style.display = 'none';
    svg.innerHTML = (t.saltos || []).filter((s) => tomas.some((x) => x.id === s)).map((s) => `<polygon class="int-aro" data-id="${s}"></polygon>`).join('');
    svg.querySelectorAll('.int-aro').forEach((g) => {
      const o = tomas.find((x) => x.id === g.dataset.id);
      g.onclick = () => ir(o.id);
      g.onmouseenter = () => { et.textContent = o.nombre; et.style.left = g.dataset.x + 'px'; et.style.top = g.dataset.y + 'px'; et.style.display = 'block'; };
      g.onmouseleave = () => { et.style.display = 'none'; };
    });
    sucio = true; cv.style.opacity = 1; yendo = false;
    for (const s of t.saltos || []) if (tomas.some((x) => x.id === s)) foto(s); // vecinas por adelantado
  }

  // arrastrar mira alrededor; rueda o pellizco acerca
  let arr = null;
  cv.addEventListener('pointerdown', (e) => { arr = [e.clientX, e.clientY]; cv.setPointerCapture(e.pointerId); });
  cv.addEventListener('pointermove', (e) => {
    if (!arr) return;
    const k = fov * RAD / cv.clientHeight;
    az += (e.clientX - arr[0]) * k; el = limEl(el + (e.clientY - arr[1]) * k);
    arr = [e.clientX, e.clientY]; sucio = true;
  });
  const soltar = () => { arr = null; };
  cv.addEventListener('pointerup', soltar);
  cv.addEventListener('pointercancel', soltar);
  cv.addEventListener('wheel', (e) => { fov = Math.max(35, Math.min(100, fov + e.deltaY * 0.04)); el = limEl(el); sucio = true; e.preventDefault(); }, { passive: false });
  const onResize = () => { sucio = true; };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  addEventListener('resize', onResize);
  addEventListener('keydown', onKey);
  box.querySelector('.int-x').onclick = close;

  function close() {
    if (cerrado) return;
    cerrado = true;
    document.body.classList.remove('int-open');
    cancelAnimationFrame(raf);
    removeEventListener('resize', onResize);
    removeEventListener('keydown', onKey);
    fotos.forEach((p) => p.then((b) => b.close()).catch(() => {}));
    gl.deleteTexture(tex); gl.deleteBuffer(buf); gl.deleteProgram(pr);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    box.remove();
  }

  fetch(`${base}/tomas.json`).then((r) => r.json()).then((cfg) => {
    if (cerrado) return;
    tomas = cfg.tomas;
    dibujar();
    ir(tomas[0].id);
  }).catch(() => { sub.textContent = 'No se pudo cargar el recorrido'; });
  return close;
}
