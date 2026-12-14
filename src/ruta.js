// Ruta en la URL, para que al recargar o compartir el enlace se vuelva al mismo lugar:
//   #disponibilidad                          la sección
//   #disponibilidad/torre-1/107              un apartamento elegido (torre y número)
//   #disponibilidad/torre-1/107/sala_cocina  dentro del interior 360 de ese apartamento, en esa toma
// Se escribe con replaceState (sin llenar el historial); solo cambia lo que el usuario hace dentro de la página.
export function leer() {
  const [seccion = '', torre, apto, toma] = decodeURIComponent(location.hash.slice(1)).split('/');
  const t = /^torre-(\d+)$/.exec(torre ?? '');
  return { seccion, torre: t ? Number(t[1]) : null, apto: apto || null, toma: toma || null };
}
const poner = (h) => { if (location.hash !== h) history.replaceState(null, '', h); };
export const escribirApto = (t, n, toma) => poner(`#disponibilidad/torre-${t}/${n}${toma ? `/${toma}` : ''}`);
export const limpiarApto = () => { if (leer().seccion === 'disponibilidad') poner('#disponibilidad'); };
