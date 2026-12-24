// Reads STEP files off the main thread, so the page stays usable.
const reader = 'vendor/';
// When the reader comes from another host, it is used only if it is exactly occt-import-js 0.0.23, checked by these fingerprints.
const SUMS = { 'occt-import-js.js': 'sha384-Z8pO9JEhFZF+mvDKxMuLvPT85VP7nly8CqYjBatl0bMeW9OsaKCes4gEUPL4nihc', 'occt-import-js.wasm': 'sha384-6BbVZ7iPDgcRszsoavxGz4TaYCwC2EkeYCy1aR9XFwqMZYXDQP+0vZSTP6Yw35iD' };
async function start() {
  if (!/^https?:/.test(reader)) { importScripts(reader + 'occt-import-js.js'); return occtimportjs({ locateFile: f => reader + f }); }
  const get = async f => { const r = await fetch(reader + f, { integrity: SUMS[f] }); if (!r.ok) throw new TypeError('Failed to fetch'); return r; };
  const [js, wasm] = await Promise.all([get('occt-import-js.js').then(r => r.blob()), get('occt-import-js.wasm').then(r => r.arrayBuffer())]);
  const url = URL.createObjectURL(js);
  try { importScripts(url); } finally { URL.revokeObjectURL(url); }
  return occtimportjs({ wasmBinary: wasm });
}
let occt;
// The reader's own errors are numbers and engine words. This says what to do instead.
const plain = err => {
  const text = String(err?.message ?? err);
  if (/^No solid shapes/.test(text)) return text;
  if (/Failed to fetch|NetworkError|importScripts|failed to load/i.test(text)) return 'The STEP reader could not be downloaded. Check your connection and add the file again.';
  if (err instanceof RangeError || /memory|alloc|OOM|out of bounds|unreachable/i.test(text)) return 'This STEP file needs more memory than a browser tab can give. Export it again without copper tracks and zones, or with fewer parts, and try once more.';
  return 'This STEP file could not be read. Export it again from your CAD or board program as STEP, and try once more.';
};
onmessage = async e => {
  const { id, buffer } = e.data;
  try {
    occt ||= start();
    const o = await occt, r = o.ReadStepFile(new Uint8Array(buffer), {
      linearUnit: 'millimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.02, angularDeflection: 0.35,
    });
    if (!r.success || !r.meshes.length) throw new Error('No solid shapes were found in this STEP file. Check that the 3D model shows in your CAD program, then export it as STEP again.');
    postMessage({ id, result: { root: r.root, meshes: r.meshes, buffer, heap: o.HEAP8 ? o.HEAP8.length : 0 } }, [buffer]);
  } catch (err) { occt = null; postMessage({ id, error: plain(err) }); }
};
