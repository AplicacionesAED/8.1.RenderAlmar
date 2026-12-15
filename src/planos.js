// Planos propios (renders de planta con cotas, 15-dic-2026): reemplazan al plano de HubSpot solo en estas unidades.
// Fuente: Downloads\ALMAR_RENDERS_360\Planos (PNG de Nano Banana 3), pasados a webp de 2400 px de ancho en public/planos.
const PLANOS = {
  '1-106': '/planos/T1_106.webp', // Torre 1 · 106 · Tipo B1
  '1-107': '/planos/T1_107.webp', // Torre 1 · 107 · Tipo A
  '2-102': '/planos/T2_102.webp', // Torre 2 · 102 · Tipo B
};
export const planoPropio = (t, n) => PLANOS[`${t}-${n}`] ?? null;
