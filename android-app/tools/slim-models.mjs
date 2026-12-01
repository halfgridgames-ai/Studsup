// Copies the 3D models the game actually uses into the app bundle, made smaller without visible change:
//  - only the files named in models/models.json (old, replaced models stay in the repo but not in the app)
//  - team models: Draco mesh compression at high precision (positions 16-bit, normals 12-bit, UVs 16-bit,
//    skin weights 16-bit); textures and skeletons are untouched. The game decodes them with lib/DRACOLoader.js.
//  - anims.glb: drops keyframes that hold exactly the same value as the keys either side of them (a bone that
//    is still), so every pose the game samples is bit-for-bit the same.
// The source files in models/ are never changed, so the website and the model tools keep the originals.
// Usage: node tools/slim-models.mjs <repo root> <www dir>
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRDracoMeshCompression } from '@gltf-transform/extensions';
import draco3d from 'draco3dgltf';
import fs from 'node:fs';
import path from 'node:path';

const [root, dest] = process.argv.slice(2);
if (!root || !dest) { console.error('usage: slim-models.mjs <repo root> <www dir>'); process.exit(1); }
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'draco3d.encoder': await draco3d.createEncoderModule(),
  'draco3d.decoder': await draco3d.createDecoderModule(),
});
const list = JSON.parse(fs.readFileSync(path.join(root, 'models/models.json'), 'utf8'));
fs.mkdirSync(path.join(dest, 'models'), { recursive: true });
fs.copyFileSync(path.join(root, 'models/models.json'), path.join(dest, 'models/models.json'));
const files = Object.entries(list).filter(([, v]) => typeof v === 'string' && v.endsWith('.glb'));
// The game sizes each team from every (count/400)th vertex of the original file (rigPrepare in index.html). Draco reorders
// vertices, so keep exactly those original vertices in the primitive's extras; the game uses them instead.
const NAMES = { POSITION: 'position', JOINTS_0: 'skinIndex', WEIGHTS_0: 'skinWeight' };
const TYPES = new Map([[Float32Array, 'f32'], [Uint8Array, 'u8'], [Uint16Array, 'u16'], [Uint32Array, 'u32'], [Int8Array, 'i8'], [Int16Array, 'i16']]);
function addRigSample(doc) {
  for (const mesh of doc.getRoot().listMeshes()) for (const prim of mesh.listPrimitives()) {
    const count = prim.getAttribute('POSITION').getCount(), st = Math.max(1, (count / 400) | 0), attrs = {};
    for (const [sem, name] of Object.entries(NAMES)) {
      const acc = prim.getAttribute(sem); if (!acc) continue;
      const src = acc.getArray(), size = acc.getElementSize(), T = src.constructor, n = Math.ceil(count / st), arr = new T(n * size);
      for (let i = 0, j = 0; i < count; i += st, j++) for (let c = 0; c < size; c++) arr[j * size + c] = src[i * size + c];
      attrs[name] = { type: TYPES.get(T), size, normalized: acc.getNormalized(), data: Buffer.from(arr.buffer).toString('base64') };
    }
    prim.setExtras({ ...prim.getExtras(), rigSample: { attrs } });
  }
}
// Lossless: a LINEAR/STEP key is removed only when it equals both neighbours exactly, so interpolation is unchanged.
function trimStillKeys(doc) {
  for (const anim of doc.getRoot().listAnimations()) for (const smp of anim.listSamplers()) {
    if (smp.getInterpolation() === 'CUBICSPLINE') continue;
    const inp = smp.getInput(), out = smp.getOutput(), t = inp.getArray(), v = out.getArray(), n = inp.getCount(), k = out.getElementSize();
    if (n < 3) continue;
    const same = (i, j) => { for (let c = 0; c < k; c++) if (v[i * k + c] !== v[j * k + c]) return false; return true; };
    const keep = [0];
    for (let i = 1; i < n - 1; i++) if (!(same(i, i - 1) && same(i, i + 1))) keep.push(i);
    keep.push(n - 1);
    if (keep.length === n) continue;
    const nt = new t.constructor(keep.length), nv = new v.constructor(keep.length * k);
    keep.forEach((i, j) => { nt[j] = t[i]; for (let c = 0; c < k; c++) nv[j * k + c] = v[i * k + c]; });
    // samplers can share an input accessor, so give each trimmed sampler its own
    smp.setInput(doc.createAccessor().setType('SCALAR').setArray(nt).setBuffer(inp.getBuffer()));
    smp.setOutput(doc.createAccessor().setType(out.getType()).setArray(nv).setNormalized(out.getNormalized()).setBuffer(out.getBuffer()));
  }
  for (const acc of doc.getRoot().listAccessors()) if (acc.listParents().length === 1) acc.dispose(); // only the Root still points at it
}
let before = 0, after = 0;
const done = new Set();
for (const [key, rel] of files) {
  if (done.has(rel)) continue; done.add(rel);
  const src = path.join(root, rel), out = path.join(dest, rel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const doc = await io.read(src);
  if (key === '_anims') {
    trimStillKeys(doc);
  } else {
    addRigSample(doc);
    doc.createExtension(KHRDracoMeshCompression).setRequired(true).setEncoderOptions({
      method: KHRDracoMeshCompression.EncoderMethod.EDGEBREAKER, encodeSpeed: 0, decodeSpeed: 5,
      quantizationBits: { POSITION: 16, NORMAL: 12, TEX_COORD: 16, COLOR: 10, GENERIC: 16 },
    });
  }
  const buf = await io.writeBinary(doc);
  fs.writeFileSync(out, buf);
  const a = fs.statSync(src).size; before += a; after += buf.length;
  console.log(`  ${rel}: ${(a / 1e6).toFixed(2)} MB -> ${(buf.length / 1e6).toFixed(2)} MB`);
}
console.log(`slim-models: ${done.size} models, ${(before / 1e6).toFixed(1)} MB -> ${(after / 1e6).toFixed(1)} MB`);
