// Recorrido 360 del interior de un apartamento, en una capa a pantalla completa. Es el visor de RENDER_360_APTO
// (web/index.html) solo con la vista realista y los puntos para caminar: sin modo Blender, sin comparar y sin edición.
// Datos por apartamento en public/interiores/<apto>/: tomas.json (puntos de cámara en coordenadas del modelo, saltos y
// marcas de las puertas) y una foto equirectangular por toma (<id>.jpg, 4096 x 2048). Nada se descarga hasta abrir el
// apartamento; al llegar a una toma se descargan en segundo plano las vecinas, para que caminar sea inmediato.
// Apartamentos con interior: los de data/interiores.json (clave torre-número, como en units.js).
import INTERIORES from '../data/interiores.json';

const RAD = Math.PI / 180;
export const interiorOf = (t, n) => INTERIORES[`${t}-${n}`] ?? null;
let abierto = null; // API del interior abierto, para revision.js si se carga después de abrirlo (ver api más abajo)
export const interiorAbierto = () => abierto;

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
// Zoom corto y suave (pedido del usuario): el campo de visión solo varía entre ZOOM_MIN y ZOOM_MAX grados y se acerca poco
// a poco a su destino; así no hay acercamientos ni alejamientos bruscos
const ZOOM_MIN = 70, ZOOM_MAX = 100, FOV_ENTRADA = 95;

// opc: { toma } toma con la que abre (si existe), onToma(id) al llegar a una toma y onCerrar() al cerrar (ruta en la URL);
// clave 'torre-número' del apartamento, para las observaciones de revisión (evento almar:interior, ver revision.js)
export function openInterior(title, info, opc = {}) {
  const base = `/interiores/${info.apto}`;
  const box = document.createElement('div');
  box.className = 'int360';
  box.innerHTML = `
    <canvas></canvas>
    <svg class="int-puntos"></svg>
    <div class="int-cab int-panel"><b>${title}</b><span class="int-sub">cargando…</span></div>
    <button class="int-x int-panel" type="button" aria-label="Cerrar">×</button>
    <p class="int-aviso">Render ilustrativo. Mobiliario, decoración y acabados son de referencia y pueden variar.</p>`;
  document.body.appendChild(box);
  const cv = box.querySelector('canvas'), svg = box.querySelector('.int-puntos');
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

  // Para las observaciones de revisión (revision.js): direcciones de la mirada (yaw, pitch en radianes, en el marco de la
  // toma) a la pantalla y al revés, captura de lo que se ve y mirar hacia un punto. alDibujar se llama tras cada cuadro.
  let pideCaptura = null;
  const api = {
    box, clave: opc.clave ?? null, toma: () => actual?.id ?? null, alDibujar: null,
    proyectar(yaw, pitch) {
      if (!vista) return null;
      const { e, tx, ty, w, h } = vista, d = [Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch)];
      const z = d[0] * e.f[0] + d[1] * e.f[1] + d[2] * e.f[2]; if (z < 0.05) return null;
      const x = d[0] * e.r[0] + d[1] * e.r[1], y = d[0] * e.u[0] + d[1] * e.u[1] + d[2] * e.u[2];
      return [(x / z / tx + 1) / 2 * w, (1 - y / z / ty) / 2 * h];
    },
    direccion(cx, cy) {
      if (!vista) return null;
      const { e, tx, ty, w, h } = vista, r = cv.getBoundingClientRect();
      const x = ((cx - r.left) / w * 2 - 1) * tx, y = (1 - (cy - r.top) / h * 2) * ty;
      const d = [e.f[0] + e.r[0] * x + e.u[0] * y, e.f[1] + e.r[1] * x + e.u[1] * y, e.f[2] + e.u[2] * y], l = Math.hypot(...d);
      return { yaw: Math.atan2(d[1], d[0]), pitch: Math.asin(d[2] / l) };
    },
    mirar(yaw, pitch) { az = yaw; el = limEl(pitch); sucio = true; },
    captura: () => new Promise((ok) => { pideCaptura = ok; sucio = true; }),
    ir: (id) => ir(id),
  };

  const teclas = new Set();
  let vista = null, cfg = null, sel = null; // editor de flechas (?editar)
  let tomas = [], actual = null, az = 0, el = -0.12, fov = FOV_ENTRADA, fovT = FOV_ENTRADA, sucio = true, raf = 0, cerrado = false, yendo = false;
  const ejes = () => {
    const f = [Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el)], r = [Math.sin(az), -Math.cos(az), 0];
    const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
    return { f, r, u };
  };
  const limEl = (v) => { const h = fov * RAD / 2; return Math.max(-Math.max(0, LIM_ABAJO - h), Math.min(Math.max(0, LIM_ARRIBA - h), v)); };

  function dibujar() {
    raf = requestAnimationFrame(dibujar);
    const ahora = performance.now(), dt = Math.min(0.05, (ahora - (dibujar.t ?? ahora)) / 1000); dibujar.t = ahora;
    // teclas de flecha: miran alrededor (izquierda y derecha giran; arriba y abajo inclinan), a velocidad fija
    const kx = (teclas.has('ArrowRight') ? 1 : 0) - (teclas.has('ArrowLeft') ? 1 : 0);
    const ky = (teclas.has('ArrowDown') ? 1 : 0) - (teclas.has('ArrowUp') ? 1 : 0);
    if (kx || ky) { az += kx * 50 * RAD * dt; el = limEl(el + ky * 35 * RAD * dt); sucio = true; }
    if (Math.abs(fovT - fov) > 0.02) { fov += (fovT - fov) * Math.min(1, 12 * dt); el = limEl(el); sucio = true; } else if (fov !== fovT) { fov = fovT; sucio = true; }
    if (!sucio || !actual) return; sucio = false;
    const w = cv.clientWidth, h = cv.clientHeight, dpr = Math.min(devicePixelRatio, 1.5); // con mipmaps no hace falta más
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    gl.viewport(0, 0, cv.width, cv.height);
    const ty = Math.tan(fov * RAD / 2), tx = ty * w / h, e = ejes();
    vista = { e, tx, ty, w, h };
    gl.uniform3fv(U('f'), e.f); gl.uniform3fv(U('r'), e.r); gl.uniform3fv(U('u'), e.u); gl.uniform2f(U('t'), tx, ty);
    gl.uniform1f(U('mira'), actual.mira * RAD);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (pideCaptura) { pideCaptura(cv.toDataURL('image/jpeg', 0.85)); pideCaptura = null; } // en el mismo cuadro: el lienzo aún tiene la imagen
    // flechas para caminar: un chevron de ~0,5 m acostado en el piso (cámara a 1,70 m), en la puerta o vano por donde
    // se pasa (marcas de la toma) o, si no hay, en la cámara de destino. Apunta desde la cámara hacia ese punto y se
    // proyecta con la misma cámara, así que se ve pintado en el piso como en el visor de referencia
    const pant = (d) => {
      const z = d[0] * e.f[0] + d[1] * e.f[1] + d[2] * e.f[2]; if (z < 0.05) return null;
      const x = d[0] * e.r[0] + d[1] * e.r[1], y = d[0] * e.u[0] + d[1] * e.u[1] + d[2] * e.u[2];
      return [(x / z / tx + 1) / 2 * w, (1 - y / z / ty) / 2 * h];
    };
    let cerca = null, dCerca = 1e9; const items = [];
    svg.querySelectorAll('.int-aro').forEach((g) => {
      const o = tomas.find((t) => t.id === g.dataset.id), m = (actual.marcas || {})[o.id] || o.p;
      const cx = m[0] - actual.p[0], cy = m[1] - actual.p[1], largo = Math.hypot(cx, cy) || 1;
      // si la toma trae la dirección de la puerta (sacada del plano), la flecha apunta por donde se cruza la puerta;
      // si no, desde la cámara hacia el punto
      // puerta cerca (hasta 2,6 m): la flecha va en la puerta y la cruza; lejos: va en el piso a 2,2 m de la cámara,
      // sobre la recta hacia la puerta (el primer tramo de la ruta del plano), así no se aplasta ni queda tras un muro
      const lejos = largo > 2.6;
      // cámara en el umbral (marca a menos de 1,2 m, casi debajo): la flecha va 1,8 m adelante, por la puerta o hacia el destino
      const encima = largo < 1.2;
      const dd = [o.p[0] - actual.p[0], o.p[1] - actual.p[1]], ld = Math.hypot(dd[0], dd[1]) || 1;
      const ve2 = encima ? ((actual.dirs || {})[o.id] || [dd[0] / ld, dd[1] / ld]) : null;
      let bx = encima ? ve2[0] * 1.8 : lejos ? cx / largo * 2.2 : cx, by = encima ? ve2[1] * 1.8 : lejos ? cy / largo * 2.2 : cy;
      const dr = encima ? ve2 : lejos ? null : (actual.dirs || {})[o.id];
      let fx = dr ? dr[0] : cx / largo, fy = dr ? dr[1] : cy / largo;
      // 15-dic-2026: posición y dirección fijas, puestas a mano (tomas.json: flechas[destino] = { x, y, rumbo }, rumbo en
      // grados, 0 = +x y sentido antihorario, como el plano); las reglas de arriba quedan solo para saltos sin fijar
      const fija = (actual.flechas || {})[o.id];
      if (fija) { bx = fija.x - actual.p[0]; by = fija.y - actual.p[1]; fx = Math.cos(fija.rumbo * RAD); fy = Math.sin(fija.rumbo * RAD); }
      g._pos = { x: +(bx + actual.p[0]).toFixed(3), y: +(by + actual.p[1]).toFixed(3), rumbo: Math.round(Math.atan2(fy, fx) / RAD) };
      const rx = -fy, ry = fx; // avance y costado de la flecha
      const punto = (a, b) => pant([bx + rx * a + fx * b, by + ry * a + fy * b, -1.70]); // a: costado, b: avance
      const z = bx * e.f[0] + by * e.f[1] - 1.70 * e.f[2];
      // chevron grueso acostado en el piso, como en la referencia: banda ancha (~14 cm), extremos y punta
      // redondeados; así el trazo se ve en perspectiva y queda pintado en el piso
      // la flecha se corre hacia atrás unos 55 cm para que quede en el piso delante de la puerta (no encima del
      // vidrio o de la hoja): la punta apunta al vano pero el cuerpo se lee acostado en el piso
      const atras = fija || lejos || encima ? 0 : dr ? 0.1 : Math.min(0.55, largo * 0.5);
      const w2 = 0.45, a0 = -0.2 - atras, a1 = 0.28 - atras, t = 0.07;
      const chevron = () => {
        const e1 = [-w2, a0], vt = [0, a1], e2 = [w2, a0];
        const d1 = [vt[0] - e1[0], vt[1] - e1[1]], l1 = Math.hypot(d1[0], d1[1]);
        const d2 = [e2[0] - vt[0], e2[1] - vt[1]], l2 = Math.hypot(d2[0], d2[1]);
        const n1 = [-d1[1] / l1, d1[0] / l1], n2 = [-d2[1] / l2, d2[0] / l2];
        const mx = n1[0] + n2[0], my = n1[1] + n2[1], ml = Math.hypot(mx, my) || 1;
        const mi = t / ((mx / ml) * n1[0] + (my / ml) * n1[1]); // inglete de la punta
        const poly = [[e1[0] + n1[0] * t, e1[1] + n1[1] * t], [vt[0] + mx / ml * mi, vt[1] + my / ml * mi],
                      [e2[0] + n2[0] * t, e2[1] + n2[1] * t], [e2[0] - n2[0] * t, e2[1] - n2[1] * t],
                      [vt[0] - mx / ml * mi, vt[1] - my / ml * mi], [e1[0] - n1[0] * t, e1[1] - n1[1] * t]];
        // esquinas redondeadas: cada vértice se cambia por un arco cuadrático muestreado sobre el piso
        const R = 0.04, out = [];
        for (let i = 0; i < poly.length; i++) {
          const p = poly[i], a = poly[(i + poly.length - 1) % poly.length], b = poly[(i + 1) % poly.length];
          const la = Math.hypot(a[0] - p[0], a[1] - p[1]) || 1, lb = Math.hypot(b[0] - p[0], b[1] - p[1]) || 1;
          const ra = Math.min(R, la * 0.45) / la, rb = Math.min(R, lb * 0.45) / lb;
          const A = [p[0] + (a[0] - p[0]) * ra, p[1] + (a[1] - p[1]) * ra];
          const B = [p[0] + (b[0] - p[0]) * rb, p[1] + (b[1] - p[1]) * rb];
          for (let j = 0; j <= 4; j++) {
            const s = j / 4, u = 1 - s;
            out.push([u * u * A[0] + 2 * u * s * p[0] + s * s * B[0], u * u * A[1] + 2 * u * s * p[1] + s * s * B[1]]);
          }
        }
        return out;
      };
      let pts = chevron().map(([a, b]) => punto(a, b));
      const ok = z > 0.3 && pts.every(Boolean);
      const xs = ok ? pts.map((q) => q[0]) : [], ys = ok ? pts.map((q) => q[1]) : [];
      const ve = ok && Math.max(...xs) > -60 && Math.min(...xs) < w + 60 && Math.max(...ys) > -60 && Math.min(...ys) < h + 60;
      const et = box.querySelector(`.int-etiqueta[data-id="${g.dataset.id}"]`);
      g.style.display = ve ? '' : 'none'; if (et) et.style.display = ve ? '' : 'none';
      if (!ve) return;
      // tamaño aparente acotado: ni diminuta al fondo ni gigante pegada a la cámara
      const anchoPx = Math.max(...xs) - Math.min(...xs);
      const k = anchoPx < 36 ? Math.min(2.6, 36 / anchoPx) : anchoPx > 70 ? Math.max(0.3, 70 / anchoPx) : 1;
      if (k !== 1) {
        pts = chevron().map(([a, b]) => punto(a * k, b * k));
        if (pts.some((q) => !q)) { g.style.display = 'none'; return; }
      }
      // a ras del piso la flecha se aplasta en una raya: si queda baja en pantalla se alarga hacia adelante (no hacia los lados)
      const alto = () => Math.max(...pts.map((q) => q[1])) - Math.min(...pts.map((q) => q[1]));
      if (alto() < 24) {
        const kb = Math.min(4, 24 / Math.max(alto(), 4));
        const p2 = chevron().map(([a, b]) => punto(a * k, b * k * kb));
        if (p2.every(Boolean)) pts = p2;
      }
      items.push({ g, et, pts, largo });
    });
    // varias flechas casi en el mismo punto (destinos que salen por el mismo pasillo): se dibuja una sola, la del
    // destino más cercano, y los nombres de todos se apilan debajo, cada uno clicable
    const cx0 = (q) => (Math.min(...q.pts.map((p) => p[0])) + Math.max(...q.pts.map((p) => p[0]))) / 2;
    const cy0 = (q) => (Math.min(...q.pts.map((p) => p[1])) + Math.max(...q.pts.map((p) => p[1]))) / 2;
    items.sort((p, q) => p.largo - q.largo);
    const grupos = [];
    for (const it of items) {
      const gr = grupos.find((x) => Math.abs(cx0(x[0]) - cx0(it)) < 70 && Math.abs(cy0(x[0]) - cy0(it)) < 45);
      if (gr) gr.push(it); else grupos.push([it]);
    }
    for (const gr of grupos) {
      const { g, et, pts } = gr[0];
      g._grupo = gr.map((x) => x.et).filter(Boolean);
      for (const x of gr.slice(1)) { x.g.style.display = 'none'; x.g._grupo = null; }
      const fl = g.querySelector('.int-flecha'), hit = g.querySelector('.int-hit');
      fl.setAttribute('points', pts.map((q) => q[0].toFixed(1) + ',' + q[1].toFixed(1)).join(' '));
      const bx0 = Math.min(...pts.map((q) => q[0])), bx1 = Math.max(...pts.map((q) => q[0]));
      const by0 = Math.min(...pts.map((q) => q[1])), by1 = Math.max(...pts.map((q) => q[1]));
      hit.setAttribute('cx', ((bx0 + bx1) / 2).toFixed(1));
      hit.setAttribute('cy', ((by0 + by1) / 2).toFixed(1));
      hit.setAttribute('r', Math.max(18, Math.min(34, (bx1 - bx0) / 2 + 8)).toFixed(0));
      // nombre: texto estático a distancia fija bajo el centro de la flecha (no depende del ángulo ni de la altura de la flecha), dentro de la pantalla
      if (et) {
        const mx = (bx0 + bx1) / 2, my = (by0 + by1) / 2 + 30;
        // sin pegarlo al borde: si la flecha sale de pantalla, el nombre se oculta con ella
        et.style.visibility = mx < 50 || mx > w - 50 || my < 70 || my > h - 24 ? 'hidden' : '';
        gr.forEach((x, i) => {
          if (!x.et) return;
          x.et.style.visibility = et.style.visibility; x.et.style.display = '';
          x.et.style.left = mx.toFixed(0) + 'px'; x.et.style.top = (my + i * 20).toFixed(0) + 'px';
        });
        const dc = Math.hypot(mx - w / 2, my - h / 2);
        if (et.style.visibility !== 'hidden' && dc < dCerca) { dCerca = dc; cerca = g._grupo; }
      }
    }
    box.querySelectorAll('.int-etiqueta').forEach((x) => x.classList.toggle('cerca', !!cerca && cerca.includes(x)));
    api.alDibujar?.();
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
    actual = t; az = (t.vista ?? t.mira) * RAD; el = -0.12; fov = fovT = FOV_ENTRADA;
    sub.textContent = t.nombre;
    const NS = 'http://www.w3.org/2000/svg';
    svg.querySelectorAll('.int-aro').forEach((x) => x.remove());
    box.querySelectorAll('.int-etiqueta').forEach((x) => x.remove());
    for (const id of (t.saltos || []).filter((s) => tomas.some((x) => x.id === s))) {
      const o = tomas.find((x) => x.id === id);
      const g = document.createElementNS(NS, 'g');
      g.setAttribute('class', 'int-aro'); g.dataset.id = id;
      g.setAttribute('role', 'button'); g.setAttribute('aria-label', 'Ir a ' + o.nombre);
      const hit = document.createElementNS(NS, 'circle'); // zona de clic
      hit.setAttribute('class', 'int-hit'); hit.setAttribute('r', '34'); hit.setAttribute('fill', 'transparent');
      const fl = document.createElementNS(NS, 'polygon'); // el chevron, una banda acostada en el piso
      fl.setAttribute('class', 'int-flecha');
      g.append(hit, fl);
      const et = document.createElement('button'); // nombre del destino
      et.type = 'button'; et.className = 'int-etiqueta'; et.dataset.id = id; et.textContent = o.nombre;
      let apaga = 0; // el apagado espera un poco para poder pasar de la flecha a los nombres de abajo sin que se oculten
      const luz = (on) => {
        clearTimeout(apaga);
        const pon = (v) => { g.classList.toggle('on', v); (g._grupo || [et]).forEach((x) => x.classList.toggle('on', v)); };
        if (on) pon(true); else apaga = setTimeout(() => pon(false), 350);
      };
      g.onmouseenter = et.onmouseenter = () => luz(true);
      g.onmouseleave = et.onmouseleave = () => luz(false);
      g.onclick = et.onclick = () => (EDITAR ? elegir(o.id) : ir(o.id));
      box.append(et);
      svg.append(g);
    }
    sucio = true; cv.style.opacity = 1; yendo = false;
    if (EDITAR) { sel = null; panelEditor(); }
    opc.onToma?.(id);
    for (const s of t.saltos || []) if (tomas.some((x) => x.id === s)) foto(s); // vecinas por adelantado
  }

  // --- Editor de flechas (?editar en la URL): clic en una flecha la elige; clic en el piso la pone ahí; Q / E la giran
  // 5° (con Mayús, 15°). "Copiar tomas.json" deja el archivo completo en el portapapeles para pegarlo en
  // public/interiores/<apto>/tomas.json
  const EDITAR = new URLSearchParams(location.search).has('editar');
  const ed = EDITAR ? document.createElement('div') : null;
  if (ed) {
    window.__intMirar = (a, b) => { az = a; el = limEl(b); sucio = true; }; // para revisar cada flecha con capturas
    ed.className = 'int-editor int-panel';
    box.append(ed); box.classList.add('editando');
  }
  const fijar = (id) => ((actual.flechas ??= {})[id] ??= { ...svg.querySelector(`.int-aro[data-id="${id}"]`)?._pos });
  function elegir(id) { sel = id; fijar(id); panelEditor(); sucio = true; }
  function panelEditor() {
    if (!ed || !actual) return;
    svg.querySelectorAll('.int-aro').forEach((g) => g.classList.toggle('sel', g.dataset.id === sel));
    const f = sel && actual.flechas?.[sel], o = sel && tomas.find((x) => x.id === sel);
    ed.innerHTML = `<b>Editor de flechas · ${actual.nombre}</b>
      ${f ? `<p>${o.nombre}: x ${f.x}, y ${f.y}, rumbo ${f.rumbo}°</p><p>Clic en el piso: mover · Q / E: girar 5° (Mayús: 15°)</p>`
          : '<p>Clic en una flecha para elegirla.</p>'}
      <button type="button" data-a="copiar">Copiar tomas.json</button><span class="ed-ok" role="status"></span>`;
    ed.querySelector('[data-a="copiar"]').onclick = async () => {
      await navigator.clipboard.writeText(JSON.stringify(cfg, null, 1) + '\n');
      ed.querySelector('.ed-ok').textContent = ' copiado';
    };
  }
  function ponerEnPiso(cx, cy) { // del punto de la pantalla al piso (1,70 m bajo la cámara)
    if (!sel || !vista) return;
    const { e, tx, ty, w, h } = vista, r = cv.getBoundingClientRect();
    const x = ((cx - r.left) / w * 2 - 1) * tx, y = (1 - (cy - r.top) / h * 2) * ty;
    const d = [e.f[0] + e.r[0] * x + e.u[0] * y, e.f[1] + e.r[1] * x + e.u[1] * y, e.f[2] + e.u[2] * y];
    if (d[2] >= -0.02) return; // mirando sobre el horizonte: no toca el piso
    const k = -1.70 / d[2], f = fijar(sel);
    f.x = +(actual.p[0] + d[0] * k).toFixed(3); f.y = +(actual.p[1] + d[1] * k).toFixed(3);
    panelEditor(); sucio = true;
  }

  // arrastrar mira alrededor; rueda o pellizco acerca
  let arr = null, arr0 = null;
  cv.addEventListener('pointerdown', (e) => { arr = arr0 = [e.clientX, e.clientY]; cv.setPointerCapture(e.pointerId); });
  cv.addEventListener('pointermove', (e) => {
    if (!arr) return;
    const k = fov * RAD / cv.clientHeight;
    az += (e.clientX - arr[0]) * k; el = limEl(el + (e.clientY - arr[1]) * k);
    arr = [e.clientX, e.clientY]; sucio = true;
  });
  const soltar = () => { arr = null; };
  cv.addEventListener('pointerup', (e) => {
    if (EDITAR && arr0 && Math.hypot(e.clientX - arr0[0], e.clientY - arr0[1]) < 4) ponerEnPiso(e.clientX, e.clientY);
    soltar();
  });
  cv.addEventListener('pointercancel', soltar);
  cv.addEventListener('wheel', (e) => { fovT = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, fovT + Math.max(-4, Math.min(4, e.deltaY * 0.02)))); sucio = true; e.preventDefault(); }, { passive: false });
  const onResize = () => { sucio = true; };
  const onKey = (e) => {
    // Esc cierra el interior, salvo que lo use primero algo de revisión abierto encima (revision.js: visor, formulario o mira)
    if (e.key === 'Escape') { if (!document.querySelector('.rev-visor, #rev-form, #rev-mira:not([hidden])')) close(); }
    else if (EDITAR && sel && /^[qe]$/i.test(e.key)) {
      const f = fijar(sel); f.rumbo = Math.round(((f.rumbo + (e.key.toLowerCase() === 'q' ? 1 : -1) * (e.shiftKey ? 15 : 5)) % 360 + 360) % 360);
      panelEditor(); sucio = true;
    }
    else if (e.key.startsWith('Arrow')) { teclas.add(e.key); e.preventDefault(); e.stopPropagation(); }
  };
  const onKeyUp = (e) => teclas.delete(e.key);
  const onBlur = () => teclas.clear();
  addEventListener('resize', onResize);
  addEventListener('keydown', onKey, true); // en captura: la órbita de atrás no debe girar con las flechas
  addEventListener('keyup', onKeyUp);
  addEventListener('blur', onBlur);
  box.querySelector('.int-x').onclick = close;

  function close() {
    if (cerrado) return;
    cerrado = true;
    document.body.classList.remove('int-open');
    opc.onCerrar?.();
    cancelAnimationFrame(raf);
    removeEventListener('resize', onResize);
    removeEventListener('keydown', onKey, true);
    removeEventListener('keyup', onKeyUp);
    removeEventListener('blur', onBlur);
    fotos.forEach((p) => p.then((b) => b.close()).catch(() => {}));
    gl.deleteTexture(tex); gl.deleteBuffer(buf); gl.deleteProgram(pr);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    box.remove();
    if (abierto === api) abierto = null;
    dispatchEvent(new CustomEvent('almar:interior-cerrado', { detail: api }));
  }

  fetch(`${base}/tomas.json`).then((r) => r.json()).then((c) => {
    if (cerrado) return;
    cfg = c; tomas = c.tomas;
    dibujar();
    ir(tomas.some((x) => x.id === opc.toma) ? opc.toma : tomas[0].id);
    abierto = api;
    dispatchEvent(new CustomEvent('almar:interior', { detail: api }));
  }).catch(() => { sub.textContent = 'No se pudo cargar el recorrido'; });
  return close;
}
