// Recorta el GLB del apartamento individual (APTO_INDIVIDUAL.ifc, Revit 2025): el IFC trae además una franja
// de ~50 m de losas y muros de los vecinos (x < 50 en el modelo). Quita los nodos cuyo centro queda en x < min_x
// y lleva el apartamento al origen (centro en planta, piso en y = 0).
// Uso: node tools/apto_crop.mjs entrada.glb salida.glb [min_x=50]
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { getBounds, prune } from '@gltf-transform/functions';

const [, , src, dst, minX = '50'] = process.argv;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(src);
const scene = doc.getRoot().listScenes()[0];

let cut = 0;
for (const node of doc.getRoot().listNodes()) {
  if (!node.getMesh()) continue;
  const { min, max } = getBounds(node);
  if ((min[0] + max[0]) / 2 < Number(minX)) { node.dispose(); cut++; }
}
await doc.transform(prune());

// nodo padre que deja el apartamento centrado en planta y con el piso en y = 0
const { min, max } = getBounds(scene);
const root = doc.createNode('apto').setTranslation([-(min[0] + max[0]) / 2, -min[1], -(min[2] + max[2]) / 2]);
for (const child of scene.listChildren()) { scene.removeChild(child); root.addChild(child); }
scene.addChild(root);

await io.write(dst, doc);
const b = getBounds(scene);
console.log('nodos quitados', cut, 'medidas', b.max.map((v, i) => (v - b.min[i]).toFixed(2)).join(' x '));
