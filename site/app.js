import * as THREE from 'three';
import { OrbitControls } from './vendor/OrbitControls.js';
import { TransformControls } from './vendor/TransformControls.js';
import { RoomEnvironment } from './vendor/RoomEnvironment.js';
import { dirName } from './engine.js';
import { partsFromStep, partsFromStl, kindOf, offBoard } from './files.js';
import { faceAt, mate } from './faces.js';
import { boxPlan, boxParts, placeInBox } from './box.js';
import { TYPES, findPlugs, plugFor, boardOf, shapeOf, likely } from './plugs.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const mm = v => (v < 0.095 ? v.toFixed(3) : v.toFixed(2)) + ' mm';
const SVG = 'http://www.w3.org/2000/svg';
const cssVar = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
function setVerdict(text, state = 'wait') { $('verdict').replaceChildren(text); $('result').dataset.state = state; }

// ---------- workers ----------

function caller(worker) {
  const waiting = new Map(); let n = 0;
  worker.onmessage = e => { const w = waiting.get(e.data.id); waiting.delete(e.data.id); if (w) e.data.error ? w.no(new Error(e.data.error)) : w.yes(e.data.result); };
  worker.onerror = e => { e.preventDefault?.(); const err = new Error(e.message || 'The checker could not start in this browser.'); waiting.forEach(w => w.no(err)); waiting.clear(); };
  return (msg, transfer = []) => new Promise((yes, no) => { waiting.set(++n, { yes, no }); worker.postMessage({ ...msg, id: n }, transfer); });
}
const checker = caller(new Worker(new URL('check-worker.js', import.meta.url), { type: 'module' }));

// ---------- state ----------

const state = {
  parts: { board: null, case: null }, files: { board: '', case: '' }, sample: true,
  pos: new THREE.Vector3(), quat: new THREE.Quaternion(), centre: new THREE.Vector3(),   // the board's place is its centre and turn
  start: { pos: new THREE.Vector3(), quat: new THREE.Quaternion() }, undo: [], line: null, result: null,
  box: null,                                     // the inside size of a plain box, when that stands in for a case file
  plugs: [], board: null,                        // the plugs to leave room for, and the bare board they are placed by
};
const both = () => state.parts.board && state.parts.case;

// ---------- 3D view ----------

let renderer;
try { renderer = new THREE.WebGLRenderer({ canvas: $('canvas'), antialias: true, alpha: true }); }
catch (err) { setVerdict('No 3D here', 'warn'); $('sub').textContent = 'This browser can\'t show 3D graphics. Try an up-to-date Chrome, Edge, Firefox or Safari.'; throw err; }
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.localClippingEnabled = true;
renderer.toneMapping = THREE.NeutralToneMapping;
const LOOKS = { iso: [-0.85, -1.2, 0.8], top: [0, -0.002, 1], front: [0, -1, 0.002], side: [1, 0, 0.002] };
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(30, 1, 0.1, 5000);
camera.up.set(0, 0, 1); camera.position.set(...LOOKS.iso).multiplyScalar(120);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.8;
const sun = new THREE.DirectionalLight(0xffffff, 1.5); sun.position.set(-1, 1.5, 3); camera.add(sun);
scene.add(camera, new THREE.HemisphereLight(0xffffff, 0x8a94a3, 0.4));
const boardRoot = new THREE.Group(), boardIn = new THREE.Group(), plugIn = new THREE.Group(), caseRoot = new THREE.Group(), marks = new THREE.Group();
boardRoot.add(boardIn, plugIn); scene.add(boardRoot, caseRoot, marks);
const orbit = new OrbitControls(camera, renderer.domElement);
const gizmo = new TransformControls(camera, renderer.domElement);
gizmo.setSize(0.8); gizmo.enabled = false;
const gizmoShape = gizmo.getHelper(); gizmoShape.visible = false; scene.add(gizmoShape);
const cutPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 1e6);
const caseFill = new THREE.MeshStandardMaterial({ roughness: 0.7, side: THREE.DoubleSide, clippingPlanes: [cutPlane] });
const caseLine = new THREE.LineBasicMaterial({ transparent: true, clippingPlanes: [cutPlane] });
const boardLine = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.4 });
const plugFill = new THREE.MeshStandardMaterial({ roughness: 0.6, transparent: true, opacity: 0.45, depthWrite: false });
const clashFill = new THREE.MeshBasicMaterial({ depthTest: false, transparent: true, opacity: 0.9, side: THREE.DoubleSide });

let queued = false;
const draw = () => { if (!queued) { queued = true; requestAnimationFrame(paint); } };
function paint() {
  queued = false;
  renderer.render(scene, camera);
  placeLabels();
}
function resize() {
  const { clientWidth: w, clientHeight: h } = $('view');
  if (!w || !h) return;
  renderer.setSize(w, h, false); camera.aspect = w / h;
  camera.updateProjectionMatrix(); draw();
}
new ResizeObserver(resize).observe($('view'));
orbit.addEventListener('change', draw);
gizmo.addEventListener('change', draw);

function clear(group) {
  group.traverse(o => { o.geometry?.dispose(); if (o.userData.own) o.material.dispose(); });
  group.clear();
}
function geometry(mesh) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  if (mesh.normals) g.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3)); else g.computeVertexNormals();
  return g;
}
function show(side) {
  const group = side === 'board' ? boardIn : caseRoot, parts = state.parts[side] || [];
  const light = parts.reduce((n, p) => n + p.meshes.reduce((k, m) => k + m.indices.length, 0), 0) < 1200000;   // outlines are skipped on very heavy models
  clear(group);
  parts.forEach((p, part) => p.meshes.forEach(m => {
    const g = geometry(m);
    let mat = caseFill;
    if (side === 'board') {
      const c = m.color ? new THREE.Color().setRGB(...m.color, THREE.SRGBColorSpace) : new THREE.Color(part ? 0xaeb4bb : 0x1f6b47);
      const metal = Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b) < 0.06 && c.g > 0.3;      // bare grey parts are drawn as metal
      mat = new THREE.MeshStandardMaterial({ color: c, roughness: metal ? 0.35 : 0.6, metalness: metal ? 0.85 : 0, side: THREE.DoubleSide });
    }
    const o = new THREE.Mesh(g, mat);
    o.userData = { side, part, mesh: m, own: side === 'board' };
    if (side === 'case') o.renderOrder = 2;
    if (light && m.indices.length < 450000) {
      const l = new THREE.LineSegments(new THREE.EdgesGeometry(g, 28), side === 'case' ? caseLine : boardLine);
      l.renderOrder = side === 'case' ? 3 : 1; group.add(l);
    }
    group.add(o);
  }));
  if (side === 'board') {
    startPlugs();
    boxOf(state.parts.board).getCenter(state.centre);
    boardIn.position.copy(state.centre).negate(); plugIn.position.copy(boardIn.position);
  }
}
function boxOf(parts) {
  const b = new THREE.Box3(), v = new THREE.Vector3();
  for (const p of parts || []) for (const m of p.meshes) for (let i = 0; i < m.positions.length; i += 3) b.expandByPoint(v.fromArray(m.positions, i));
  return b;
}
function frame(box = new THREE.Box3().setFromObject(caseRoot).union(new THREE.Box3().setFromObject(boardIn)), pad = 1.12) {
  if (box.isEmpty()) return;
  const s = box.getBoundingSphere(new THREE.Sphere()), way = camera.position.clone().sub(orbit.target).normalize();
  const half = THREE.MathUtils.degToRad(camera.fov / 2), wide = Math.atan(Math.tan(half) * camera.aspect);
  const far = Math.max(s.radius, 2) * pad / Math.sin(Math.min(half, wide));
  orbit.target.copy(s.center); camera.position.copy(s.center).addScaledVector(way, far);
  camera.near = far / 200; camera.far = far * 20; camera.updateProjectionMatrix();
  orbit.update(); draw();
}
$('frame').onclick = () => frame();
document.querySelectorAll('[data-look]').forEach(b => {
  b.onclick = () => { camera.position.copy(orbit.target).add(new THREE.Vector3(...LOOKS[b.dataset.look])); frame(); };
});

// Measurements are page text laid over the picture, so they stay sharp. The corner arrows show which way X, Y and Z point.
let pins = [];
const arrows = ['X', 'Y', 'Z'].map((t, i) => {
  const line = document.createElementNS(SVG, 'line'), text = document.createElementNS(SVG, 'text');
  line.setAttribute('class', 'a' + i); text.setAttribute('class', 'a' + i); text.textContent = t;
  $('triad').append(line, text);
  return { line, text, dir: new THREE.Vector3().setComponent(i, 1) };
});
function placeLabels() {
  const w = $('view').clientWidth, h = $('view').clientHeight, v = new THREE.Vector3(), taken = [];
  for (const p of pins) {
    v.copy(p.at).project(camera);
    p.x = (v.x + 1) / 2 * w; p.y = (1 - v.y) / 2 * h; p.on = v.z < 1;
    p.w ||= p.node.offsetWidth; p.h ||= p.node.offsetHeight;
  }
  // A label that would cover another one gets a longer leader line. The lowest on the screen is placed first.
  for (const p of [...pins].sort((a, b) => b.y - a.y)) {
    let lead = 22;
    const covers = t => Math.abs(t.x - p.x) < (t.w + p.w) / 2 + 4 && Math.abs(t.y - t.lead - t.h / 2 - (p.y - lead - p.h / 2)) < (t.h + p.h) / 2 + 4;
    if (p.on) { while (lead < 240 && taken.some(covers)) lead += 6; taken.push({ x: p.x, y: p.y, w: p.w, h: p.h, lead }); }
    p.node.style.setProperty('--lead', lead + 'px');
    p.node.style.transform = `translate(${p.x}px,${p.y}px) translate(-50%,calc(-100% - ${lead}px))`;
    p.node.style.visibility = p.on ? 'visible' : 'hidden';
  }
  for (const a of arrows) {
    v.copy(a.dir).transformDirection(camera.matrixWorldInverse);
    a.text.setAttribute('opacity', Math.hypot(v.x, v.y) < 0.3 ? 0 : 1);          // an arrow pointing at the viewer has no room for its letter
    a.line.setAttribute('x2', (v.x * 20).toFixed(1)); a.line.setAttribute('y2', (-v.y * 20).toFixed(1));
    a.text.setAttribute('x', (v.x * 28).toFixed(1)); a.text.setAttribute('y', (-v.y * 28).toFixed(1));
  }
}

// A measured grid under the model gives a sense of size.
let floor = null;
function drawFloor() {
  if (floor) { floor.removeFromParent(); floor.traverse(o => { o.geometry.dispose(); o.material.dispose(); }); floor = null; }
  const b = new THREE.Box3().setFromObject(caseRoot);
  if (b.isEmpty()) b.setFromObject(boardIn);
  $('scale').textContent = '';
  if (b.isEmpty()) return draw();
  const size = b.getSize(new THREE.Vector3()), mid = b.getCenter(new THREE.Vector3()), span = Math.max(size.x, size.y, 1);
  const step = [1, 5, 10, 50, 100, 500].find(s => span * 1.8 / s <= 30) || 1000;
  const bold = step * (String(step)[0] === '5' ? 2 : 5), half = Math.ceil(span * 0.9 / bold) * bold;      // every 2nd or 5th line is stronger
  floor = new THREE.GridHelper(half * 2, half * 2 / step, cssVar('--grid'), cssVar('--grid'));
  floor.add(new THREE.GridHelper(half * 2, half * 2 / bold, cssVar('--grid-strong'), cssVar('--grid-strong')));
  floor.rotation.x = Math.PI / 2;
  floor.position.set(Math.round(mid.x / bold) * bold, Math.round(mid.y / bold) * bold, b.min.z - size.z * 0.004 - 0.02);
  floor.traverse(o => { o.material.transparent = true; o.material.depthWrite = false; });
  scene.add(floor);
  $('scale').textContent = `Grid ${step} mm`;
  draw();
}

function setCut() {
  const i = +$('cutaxis').value, b = new THREE.Box3().setFromObject(caseRoot), k = $('cut').value / 100;
  if (b.isEmpty()) return;
  const lo = b.min.getComponent(i), hi = b.max.getComponent(i);
  cutPlane.normal.set(0, 0, 0).setComponent(i, -1);
  cutPlane.constant = k >= 1 ? 1e6 : lo + (hi - lo) * k;
  draw();
}
$('cut').oninput = $('cutaxis').onchange = setCut;
function setGhost(on) {
  $('ghost').setAttribute('aria-pressed', on);
  Object.assign(caseFill, { transparent: on, opacity: on ? 0.16 : 1, depthWrite: !on, needsUpdate: true });
  caseLine.opacity = on ? 0.8 : 0.45; draw();
}
$('ghost').onclick = () => setGhost($('ghost').getAttribute('aria-pressed') !== 'true');
function applyTheme() {
  caseFill.color.set(cssVar('--case')); caseLine.color.set(cssVar('--edge'));
  boardLine.color.set(cssVar('--part-edge')); clashFill.color.set(cssVar('--clash')); plugFill.color.set(cssVar('--accent'));
  drawFloor();
}
new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
applyTheme();

// ---------- the board's position ----------

const wholeMatrix = () => new THREE.Matrix4().compose(state.pos, state.quat, new THREE.Vector3(1, 1, 1)).multiply(new THREE.Matrix4().makeTranslation(state.centre.clone().negate()));
function takeMatrix(array) {
  new THREE.Matrix4().fromArray(array).multiply(new THREE.Matrix4().makeTranslation(state.centre)).decompose(state.pos, state.quat, new THREE.Vector3());
}
const spot = () => ({ pos: state.pos.clone(), quat: state.quat.clone() });
const remember = () => { state.undo.push({ ...spot(), start: state.start, option: state.option }); if (state.undo.length > 100) state.undo.shift(); };   // the way it was lined up is kept too, so Undo can't turn an unconfirmed guess into a moved position
function moved(check = true) {
  boardRoot.position.copy(state.pos); boardRoot.quaternion.copy(state.quat); boardRoot.updateMatrixWorld(true);
  const d = state.pos.clone().sub(state.start.pos).toArray();
  d.forEach((v, i) => { const f = $('mv' + i); if (document.activeElement !== f) f.value = +v.toFixed(3); });
  $('undo').disabled = !state.undo.length;
  draw();
  if (check) recheck();
}
function shift(vec) { remember(); state.pos.add(vec); moved(); }

const stepSize = () => +$('step').value || 0.1;
const FAR = 10000;                               // typed moves are held to 10 m either way
// Many keyboards have a comma where the decimal point is. A number box would drop it and turn 0,5 into 5.
function commaIsPoint(input) {
  input.addEventListener('keydown', e => { if (e.key === ',' && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); document.execCommand('insertText', false, '.'); } });
  input.addEventListener('paste', e => { const t = e.clipboardData?.getData('text') || ''; if (/^\s*[-+]?\d*,\d+\s*$/.test(t)) { e.preventDefault(); document.execCommand('insertText', false, t.trim().replace(',', '.')); } });
}
['X', 'Y', 'Z'].forEach((name, i) => {
  const input = el('input', { id: 'mv' + i, type: 'number', step: 'any', value: '0' });
  input.setAttribute('aria-label', `Moved along ${name}, in mm`);
  const by = s => el('button', { type: 'button', className: 'nudge', textContent: s < 0 ? '−' : '+', onclick: () => shift(new THREE.Vector3().setComponent(i, s * stepSize())) });
  commaIsPoint(input);
  input.onchange = () => {
    const v = Math.max(-FAR, Math.min(FAR, input.valueAsNumber));
    if (Number.isFinite(v)) { remember(); state.pos.setComponent(i, state.start.pos.getComponent(i) + v); }
    const here = document.activeElement === input;
    input.blur(); moved();
    if (here && !matchMedia('(pointer: coarse)').matches) input.focus({ preventScroll: true });   // Enter keeps the keyboard user's place; on a phone the on-screen keys close
  };
  $('moves').append(el('div', { className: 'mv' }, el('b', { className: 'a' + i, textContent: name }), input, el('span', { textContent: 'mm' }), by(-1), by(1)));
});
function nameNudges() {
  document.querySelectorAll('.mv').forEach((m, i) => m.querySelectorAll('.nudge').forEach((b, k) => b.setAttribute('aria-label', `Move ${stepSize()} mm towards ${k ? '+' : '−'}${'XYZ'[i]}`)));
}
$('step').onchange = nameNudges; nameNudges();
$('turns').onclick = e => {
  const i = e.target.dataset.turn;
  if (i === undefined) return;
  remember();
  state.quat.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3().setComponent(+i, 1), Math.PI / 2)).normalize();
  moved();
};
$('undo').onclick = () => {
  const s = state.undo.pop(), here = document.activeElement === $('undo');
  if (s) {
    state.pos.copy(s.pos); state.quat.copy(s.quat);
    if (s.option && s.start !== state.start) { state.start = s.start; ways(s.option); }   // back on another way of lining up: it is confirmed only if it was before
    moved();
  }
  if (here && $('undo').disabled) $('reset').focus({ preventScroll: true });   // a button that turns off drops the keyboard's place, so hand it to the next one
};
$('reset').onclick = () => { remember(); state.pos.copy(state.start.pos); state.quat.copy(state.start.quat); moved(); frame(); };
commaIsPoint($('clear'));
$('clear').onchange = () => {                    // an empty box means the usual 0.2, and the box always shows the limit really used
  const v = $('clear').valueAsNumber;
  $('clear').value = Number.isFinite(v) ? Math.min(5, Math.max(0, v)) : 0.2;
  recheck();
};

let before;
gizmo.addEventListener('mouseDown', () => { before = spot(); });
gizmo.addEventListener('dragging-changed', e => { orbit.enabled = !e.value; });
gizmo.addEventListener('objectChange', () => { state.pos.copy(boardRoot.position); moved(); });
gizmo.addEventListener('mouseUp', () => { if (before && !before.pos.equals(state.pos)) { state.undo.push(before); $('undo').disabled = false; } });
function setDrag(on) {
  $('drag').setAttribute('aria-pressed', on);
  gizmo.enabled = on; gizmoShape.visible = on;
  on ? gizmo.attach(boardRoot) : gizmo.detach();
  if (on) { setMatch(false); toView(); }
  draw();
}
$('drag').onclick = () => setDrag(!gizmo.enabled);

// Match two faces: click one on the board, then the one it should meet on the case.
let picking = null;
const pickFill = new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.85, side: THREE.DoubleSide });
const toView = () => $('view').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
const tap = () => matchMedia('(pointer: coarse)').matches ? 'tap' : 'click';
function say(text) { $('hint').hidden = !text; $('hint').textContent = text || ''; }
function setMatch(on) {
  $('match').setAttribute('aria-pressed', on);
  if (picking?.mark) { picking.mark.removeFromParent(); picking.mark.geometry.dispose(); }
  picking = on ? { first: null, mark: null } : null;
  say(on ? `${tap() === 'tap' ? 'Tap' : 'Click'} a flat face or a round hole on the board.` : '');
  if (on) { setDrag(false); toView(); }
  draw();
}
$('match').onclick = () => setMatch(!picking);
addEventListener('keydown', e => { if (e.key === 'Escape' && (picking || gizmo.enabled) && !gizmo.dragging) { setMatch(false); setDrag(false); } });
let down;
renderer.domElement.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('webglcontextrestored', () => setTimeout(draw));   // the graphics card can drop the picture, for example after sleep. Draw it again when it is back.
renderer.domElement.addEventListener('pointerup', e => {
  if (!picking || !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return;
  const r = renderer.domElement.getBoundingClientRect(), ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2), camera);
  const side = picking.first ? 'case' : 'board';
  const hit = ray.intersectObject(side === 'board' ? boardIn : caseRoot).find(h => h.object.isMesh && (side === 'board' || cutPlane.distanceToPoint(h.point) > 0));
  if (!hit) return say(`That missed the ${side}. Try again.`);
  const face = faceAt(hit.object.userData.mesh, hit.faceIndex);
  if (!face) return say('That face is neither flat nor a round hole. Pick another one.');
  const m = hit.object.matrixWorld, turn = new THREE.Matrix3().setFromMatrix4(m);
  const world = { kind: face.kind, point: new THREE.Vector3(...face.point).applyMatrix4(m), dir: new THREE.Vector3(...face.dir).applyMatrix3(turn).normalize() };
  if (!picking.first) {
    picking.first = world;
    const g = new THREE.BufferGeometry(), p = hit.object.userData.mesh;
    g.setAttribute('position', new THREE.BufferAttribute(p.positions, 3)); g.setIndex(face.triangles.flatMap(t => [p.indices[3*t], p.indices[3*t+1], p.indices[3*t+2]]));
    picking.mark = new THREE.Mesh(g, pickFill); picking.mark.renderOrder = 15; boardIn.add(picking.mark);
    say(world.kind === 'round' ? `Now ${tap()} the matching hole or post on the case.` : `Now ${tap()} the flat face on the case it should meet.`);
    return draw();
  }
  const go = mate(picking.first, world);
  if (go.error) return say(go.error);
  setMatch(false); shift(new THREE.Vector3(...go.move));
});

// ---------- checking ----------

let round = 0, busy = false, again = false;
async function recheck() {
  if (!both()) return;
  if (busy) { again = true; return; }
  busy = true;
  do {
    again = false;
    if (!both()) break;                          // a file was swapped while a check ran: the checker still holds the old one
    const mine = round, c = tightLimit(), at = wholeMatrix(), asked = state.plugs.filter(p => p.on);
    const slow = setTimeout(() => { if (mine === round) { setVerdict('Checking'); $('sub').textContent = $('rows').children.length ? 'The rows below are from the last position.' : ''; } }, 600);
    try {
      const r = await checker({ op: 'check', matrix: at.toArray(), opts: { clearance: c, plugs: asked.map(shapeOf) } });
      if (mine === round && !again && both()) { r.limit = c; r.asked = asked.map(p => ({ ...p })); report(r, at); }
    } catch (err) { if (mine === round) { report(null); trouble(err.message); } }
    clearTimeout(slow);
  } while (again);
  busy = false;
}

// "No clashes" in green is only for a board that lies in the case, with every shape checked, in a position that is not a guess.
const POINT = 'Marked in red. Select one to zoom in.';
const FULL = 0.98;                               // share of the board's outline that has to be inside the case's outline
let agreed = {};                                 // the line-up and start position that the user has said is right
const settledOn = () => agreed.line === state.line && agreed.start === state.start;
const untouched = () => state.pos.distanceTo(state.start.pos) < 1e-6 && Math.abs(state.quat.dot(state.start.quat)) > 1 - 1e-9;
const way = d => d >> 1 === 2 ? (d & 1 ? 'down (−Z)' : 'up (+Z)') : `${d & 1 ? 'against' : 'along'} the ${d >> 1 ? 'green' : 'red'} arrow (${dirName(d)})`;
const near = (r, limit) => [...r.tight, ...r.touching.filter(t => t.elsewhere?.gap < limit).map(t => ({ ...t, gap: t.elsewhere.gap, rests: true }))];

function report(r, at = wholeMatrix()) {
  state.result = r;
  clear(marks); pins.forEach(p => p.node.remove()); pins = [];
  $('rows').replaceChildren(); $('copy').hidden = !r?.inside;
  if (!r) plugStates(r);
  if (!r) { setVerdict(both() ? 'Not checked' : state.parts.case ? 'Now add the board' : state.parts.board ? 'Now add the case' : 'Add both files'); $('sub').textContent = ''; return draw(); }
  const caseName = i => state.parts.case[i]?.name || 'case', caseOnly = state.parts.case.length === 1;
  const hits = c => caseOnly ? 'the case' : c.hits.map(caseName).join(' and ');
  const rough = c => c.exact === false ? ' Checked with a simplified outline, because its 3D model has gaps.' : '';
  const limit = r.limit ?? tightLimit(), lost = r.unchecked || [], tight = near(r, limit);   // the limit the check was run with, not what is being typed
  const n = r.clashes.length, out = Math.max(1, Math.round((1 - r.share) * 100));
  const guess = state.line?.confidence === 'low' && !settledOn() && untouched();
  const outside = r.share < 0.5 && !settledOn();
  const loose = !r.touching.length && !r.tight.length && !settledOn();
  const sure = 'If the board sits where it should, select "This position is right". If not, move it.';
  const stuck = r.inside ? r.plugs.filter(p => p.hits.length) : [], k = stuck.length, blocked = `${k} plug${k > 1 ? 's' : ''} blocked`;
  const found = n ? `${n} clash${n > 1 ? 'es were' : ' was'} found here, marked in red. ` : k ? `${blocked[0].toUpperCase() + blocked.slice(1)} here, marked in red. ` : '';
  const [head, kind, sub, ask] =
    lost.length && !n && !k ? ['Not fully checked', 'warn', 'Nothing clashes among the shapes that could be read. The ones listed below could not be checked.']
    : !r.inside ? ['Not in the case yet', 'warn', 'Move the board into the case to check it.']
    : outside ? ['Check the position first', 'warn', `${out > 99 ? 'All' : `About ${out}%`} of the board ${out > 99 ? 'is outside' : 'sticks out past'} the case. ${found}Move the board into the case, or add the missing piece of the case. If the case is a plate or an open frame and the board sits where it should, select "This position is right".`, true]
    : guess ? ['Check the position first', 'warn', `The position is a guess. ${found}${sure}`, true]
    : n ? [`${n} clash${n > 1 ? 'es' : ''}${k ? ', ' + blocked : ''}`, 'bad', POINT + (lost.length ? ' Some shapes could not be checked. They are listed below.' : '')]
    : k && !loose ? [blocked, 'bad', 'The board clears the case, but there is no room to push ' + (k > 1 ? 'these plugs' : 'this plug') + ' in. ' + POINT + (lost.length ? ' Some shapes could not be checked. They are listed below.' : '')]
    : r.share < FULL ? ['Check what sticks out', 'warn', `Nothing clashes where the board meets the case, but about ${out}% of the board sticks out past it, where nothing was checked. If a lid or another piece of the case is missing, add it.`]
    : loose ? ['Check the position first', 'warn', 'The board touches nothing in the case. ' + (k ? found : '') + sure, true]
    : ['No clashes', 'ok', 'Nothing clashes in this position.' + (r.touching.length ? ' Parts that touch the case are listed below. Check that each one is meant to touch.' : '')
        + (tight.length ? '' : ` No ${r.touching.length ? 'other ' : ''}gap under ${limit} mm was found.`)
        + (r.touching.length + r.tight.length ? '' : ' The board rests on nothing in these files, so check how it is held.')];
  setVerdict(head, kind);
  plugStates(r);
  $('sub').textContent = sub;
  if (!state.sample) count(kind === 'bad' ? 'clash' : kind === 'ok' ? 'clear' : 'unsure');

  for (const c of r.clashes) {
    const box = new THREE.Box3(new THREE.Vector3(...c.box.min), new THREE.Vector3(...c.box.max));
    for (const m of c.meshes) { const o = new THREE.Mesh(geometry(m), clashFill); o.renderOrder = 10; marks.add(o); }
    const text = c.move ? mm(c.move.dist) : 'Clash';
    pins.push({ at: box.getCenter(new THREE.Vector3()), node: $('labels').appendChild(el('span', { textContent: text })) });
    row('clash', c.name, text, (c.move ? `Hits ${hits(c)}. Make ${text} more room in the case here, or move just this part ${text} ${way(c.move.dir)}.`
      : `Hits ${hits(c)}. The overlap is ${c.size.map(v => v.toFixed(2)).join(' × ')} mm. No straight move of this part up to 5 mm clears it, so check the position.`) + rough(c),
      () => frame(box.clone().expandByScalar(4)));
  }
  for (const p of stuck) plugRow(p, caseName, caseOnly);
  if (r.boardMove && !ask) offer(r, at, limit);   // not while the position is in question: one click on it would drop the question
  for (const t of r.tight) row('tight', t.name, mm(t.gap), `Tight gap to ${hits(t)}.` + rough(t));
  for (const t of r.touching) {                  // every part that touches the case is named, so that nobody has to guess what "rests" covers
    const g = t.elsewhere?.gap < limit ? t.elsewhere.gap : null;
    row(g === null ? 'touch' : 'tight', t.name, g === null ? 'Touching' : mm(g), (g === null ? `Touches ${hits(t)}. That is fine if it is meant to rest there.` : `Touches ${hits(t)}. At its other sides the tightest gap is ${mm(g)}.`) + rough(t));
  }
  for (const u of lost) row('lost', u.name, 'Unread', `This ${u.side === 'case' ? 'piece of the case' : 'part'} has holes in its 3D model, so it couldn't be fully checked.`);
  if (ask) row('fix ask', 'This position is right', '', 'Select this once you have looked at where the board sits in the picture.', () => { agreed = { line: state.line, start: state.start }; report(r, at); });
  draw();
}
// Says what stops a plug. Distances are counted from the front of the socket.
function plugRow(p, caseName, caseOnly) {
  const asked = state.result.asked, plug = asked[state.result.plugs.indexOf(p)], t = TYPES[plug.type], kind = plug.type === 'other' ? 'plug' : t.label + ' plug';
  const body = p.hits.filter(h => h.piece === 'body'), hits = body.length ? body : p.hits, first = hits.reduce((a, b) => b.from < a.from ? b : a);
  const box = hits.reduce((b, h) => b.union(new THREE.Box3(new THREE.Vector3(...h.box.min), new THREE.Vector3(...h.box.max))), new THREE.Box3());
  for (const h of hits) for (const m of h.meshes) { const o = new THREE.Mesh(geometry(m), clashFill); o.renderOrder = 10; marks.add(o); }
  const names = [...new Set(hits.map(h => h.what === 'case' ? (caseOnly ? 'the case' : caseName(h.index)) : h.what === 'plug' ? `the plug for ${asked[h.index].name}` : state.parts.board[h.index].name))].join(' and ');
  const short = Math.max(...hits.map(h => h.to)) - t.gap, only = hits.every(h => h.what === 'case'), size = `${+plug.w.toFixed(2)} × ${+plug.h.toFixed(2)} mm`;
  const wall = only && short < 10;                                          // a wall in front of the socket, not something beside the whole plug
  const text = !body.length ? `Something is in the way of the cable, ${mm(first.from)} out from the socket: ${names}. Make room there, or use a cable with an angled plug.`
    : wall ? `The ${kind} is ${size}, and it hits ${names} before it is fully in. It stops up to ${mm(short)} short. Make the opening bigger than the plug there, or move the socket ${mm(short)} closer to the outside.${t.limit && plug.w === t.w && plug.h === t.h ? ' This is the largest plug the USB standard allows, so a slimmer one may still go in.' : ''}`
    : `The ${kind} is ${size}, and ${names} ${hits.length > 1 && names.includes(' and ') ? 'are' : 'is'} in its way${first.from < 0.05 ? ', right at the socket' : `, starting ${mm(first.from)} out from the socket`}.`;
  const figure = !body.length ? 'Cable blocked' : wall ? mm(short) + ' short' : 'Blocked';
  pins.push({ at: box.getCenter(new THREE.Vector3()), node: $('labels').appendChild(el('span', { textContent: figure })) });
  row('clash', `Plug for ${plug.name}`, figure, text, () => frame(box.clone().expandByScalar(8)));
}
// A move of the whole board is offered only after a check at the new place has found no clash there.
async function offer(r, at, limit) {
  const m = r.boardMove, d = new THREE.Vector3().setComponent(m.dir >> 1, (m.dir & 1 ? -1 : 1) * m.dist);
  let a;
  try { a = await checker({ op: 'check', matrix: new THREE.Matrix4().makeTranslation(d).multiply(at).toArray(), opts: { clearance: limit, plugs: plugShapes() } }); } catch { return; }
  if (state.result !== r || a.clashes.length || !a.inside) return;
  const tight = near(a, limit).sort((x, y) => x.gap - y.gap);
  const off = r.touching.filter(t => ![...a.touching, ...tight].some(u => u.part === t.part));
  const rub = a.touching.filter(t => !r.touching.some(u => u.part === t.part));
  const cost = (tight.length ? ` It leaves a tight gap of ${mm(tight[0].gap)} at ${tight[0].name}${tight.length > 1 ? `, and ${tight.length - 1} more` : ''}.` : '')
    + (off.length ? ` ${off[0].name} would no longer rest on the case.` : '')
    + (rub.length ? ` ${rub[0].name}${rub.length > 1 ? ` and ${rub.length - 1} more` : ''} would then only just touch the case.` : '')
    + (a.plugs.filter(p => p.hits.length).length > r.plugs.filter(p => p.hits.length).length ? ' More plugs would then be blocked.' : '');
  const node = row('fix', 'Move the whole board', mm(m.dist), `A check with the whole board moved ${mm(m.dist)} ${way(m.dir)} found no clash.${cost} Select to try it.`, () => shift(d));
  [...$('rows').querySelectorAll('.clash')].pop()?.after(node);
}
const tightLimit = () => { const v = $('clear').valueAsNumber; return v >= 0 ? v : 0.2; };
function row(kind, name, figure, text, act) {
  const n = el(act ? 'button' : 'div', { className: 'row ' + kind }, el('i'), el('strong', { textContent: name }), el('em', { textContent: figure }), el('small', { textContent: text }));
  if (act) {
    n.type = 'button';
    n.onclick = () => { $('rows').querySelectorAll('[aria-current]').forEach(o => o.removeAttribute('aria-current')); if (kind === 'clash') n.setAttribute('aria-current', 'true'); act(); };
  }
  $('rows').append(n);
  return n;
}
$('copy').onclick = async () => {
  const rows = [...$('rows').children].filter(r => !r.classList.contains('ask')).map(r => `- ${[r.querySelector('strong').textContent, r.querySelector('em').textContent].filter(Boolean).join(': ')}. ${r.querySelector('small').textContent}`);
  const text = [`Board: ${state.files.board}`, `Case: ${state.files.case}`, $('verdict').textContent, $('sub').textContent.replace(POINT, '').replace(', marked in red', '').trim(), ...rows].filter(Boolean).join('\n');
  try { await navigator.clipboard.writeText(text); $('copy').textContent = 'Copied'; } catch { $('copy').textContent = 'Copying was blocked'; }
  setTimeout(() => { $('copy').textContent = 'Copy report'; }, 1800);
};

// ---------- plugs and cables ----------

const plugShapes = () => state.plugs.filter(p => p.on).map(shapeOf);
function startPlugs() {
  const parts = state.parts.board;
  state.plugs = parts ? findPlugs(parts) : []; state.board = parts && boardOf(parts);
  listPlugs(); drawPlugs();
}
function plugsChanged() { listPlugs(); drawPlugs(); recheck(); }
function drawPlugs() {
  plugIn.traverse(o => o.geometry?.dispose()); plugIn.clear();
  const rod = (w, h, r, from, to) => {
    r = Math.min(r, w / 2 - 1e-3, h / 2 - 1e-3); const s = new THREE.Shape(), x = w / 2, y = h / 2;
    s.moveTo(-x + r, -y).lineTo(x - r, -y).absarc(x - r, -y + r, r, -Math.PI / 2, 0).lineTo(x, y - r).absarc(x - r, y - r, r, 0, Math.PI / 2).lineTo(-x + r, y).absarc(-x + r, y - r, r, Math.PI / 2, Math.PI).lineTo(-x, -y + r).absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5);
    return new THREE.ExtrudeGeometry(s, { depth: to - from, bevelEnabled: false, curveSegments: 12 }).translate(0, 0, from);
  };
  for (const s of plugShapes()) {
    const at = new THREE.Matrix4().fromArray(s.matrix), bars = [rod(s.w, s.h, s.r, s.from, s.body)];
    if (s.cable && s.out > s.body) bars.push(rod(s.cable, s.cable, s.cable / 2, s.body, s.out));
    for (const g of bars) { const o = new THREE.Mesh(g.applyMatrix4(at), plugFill); o.renderOrder = 4; plugIn.add(o); }
  }
  draw();
}
function listPlugs() {
  const parts = state.parts.board, list = state.plugs;
  $('plugs').hidden = !parts || parts.length < 2;
  if ($('plugs').hidden) return;
  $('plugsay').textContent = list.length ? 'A tick leaves room for the plug and the start of its cable, shown in blue. Sizes are in mm. Set your own plug\'s size if it differs.'
    : 'No USB, HDMI, network, power or audio socket was recognised by its name. Pick a part below to leave room for its plug.';
  $('pluglist').replaceChildren(...list.map(p => {
    const tick = el('input', { type: 'checkbox', checked: p.on, onchange: () => { p.on = tick.checked; plugsChanged(); } });
    const node = el('div', { className: 'plug' }, el('label', {}, tick, el('strong', { textContent: p.name })), el('em'));
    if (!p.on) return node;
    const type = el('select', { onchange: () => { Object.assign(p, plugFor(parts[p.part], state.board, type.value, p.dir)); plugsChanged(); } }, ...Object.entries(TYPES).map(([k, t]) => el('option', { value: k, textContent: t.label, selected: k === p.type })));
    type.setAttribute('aria-label', `Plug for ${p.name}`);
    const box = (key, name, most) => {
      const i = el('input', { type: 'number', min: 1, max: most, step: 'any', value: +p[key].toFixed(2), inputMode: 'decimal' });
      i.setAttribute('aria-label', `${name} for ${p.name}, in mm`); commaIsPoint(i);
      i.onchange = () => { const v = i.valueAsNumber; if (Number.isFinite(v)) p[key] = Math.min(most, Math.max(1, v)); plugsChanged(); };
      return el('label', {}, name.split(' ').pop(), i);
    };
    const turn = el('button', { type: 'button', textContent: 'Turn', title: 'Point the plug another way', onclick: () => {
      Object.assign(p, { ...plugFor(parts[p.part], state.board, p.type, (p.dir + 1) % 6), w: p.w, h: p.h, out: p.out }); plugsChanged();
    } });
    turn.setAttribute('aria-label', `Point the plug for ${p.name} another way`);
    node.append(el('div', { className: 'plugset' }, type, turn), el('div', { className: 'plugset' }, box('w', 'Plug wide', 100), box('h', 'Plug high', 100), box('out', 'Reach out', 200)));
    return node;
  }));
  const rest = parts.map((p, i) => ({ p, i })).filter(({ i }) => i !== state.board.part && !list.some(q => q.part === i)).sort((a, b) => likely(b.p) - likely(a.p) || a.i - b.i);
  $('plugadd').hidden = !rest.length;
  $('plugadd').replaceChildren(el('option', { value: '', textContent: 'Add a plug to another part' }), ...rest.map(({ p, i }) => el('option', { value: i, textContent: p.name })));
  plugStates(state.result);
}
$('plugadd').onchange = () => {
  const i = +$('plugadd').value, part = state.parts.board[i];
  if ($('plugadd').value === '') return;
  state.plugs.push({ part: i, name: part.name, on: true, ...plugFor(part, state.board, 'other') });
  plugsChanged();
};
function plugStates(r) {
  [...$('pluglist').children].forEach((n, i) => {
    const got = state.plugs[i]?.on && r?.inside && r.plugs.find(p => p.part === state.plugs[i].part);
    n.querySelector('em').textContent = got ? (got.hits.length ? 'Blocked' : 'Has room') : state.plugs[i]?.on ? '' : 'Not checked';
    n.dataset.state = got ? (got.hits.length ? 'bad' : $('result').dataset.state === 'warn' ? '' : 'ok') : '';   // not green while the board's position is in question
  });
}

// ---------- counting ----------

// On pcbfitcheck.com only: adds one to a tally each time somebody's own files get checked. Sends the outcome and nothing about the files.
const TALLY = 'https://tally.pcbfitcheck.com/';
let counted = '';
function count(outcome) {
  const pair = turnOf.board + '/' + (state.box ? 'box' : turnOf.case);   // trying several box sizes counts once
  if (!/^(www\.)?pcbfitcheck\.com$/.test(location.hostname) || counted === pair) return;
  counted = pair;
  fetch(TALLY, { method: 'POST', referrerPolicy: 'no-referrer', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ outcome }).toString() }).catch(() => {});
}

// ---------- files ----------

function trouble(text, button, act) {
  $('problem').hidden = !text; $('problem').textContent = text || '';
  if (button) $('problem').append(el('button', { type: 'button', textContent: button, onclick: act }));
}
function label(side, text) { $(side + 'name').textContent = text || (side === 'board' ? 'Choose a STEP file' : 'Choose STEP or STL files'); }

// Each side has its own STEP reader, so both files can be read at once. Choosing another file stops the read in hand,
// a reader that fails is replaced on the next try, and one that grew large is let go to give its memory back.
const readers = { board: null, case: null };
function stopReader(side) { const r = readers[side]; readers[side] = null; if (r) { r.worker.terminate(); r.stop?.(); } }
function readStepFor(side, buffer) {
  const r = readers[side] ||= { worker: new Worker(new URL('step-worker.js', import.meta.url)) };
  return new Promise((yes, no) => {
    r.stop = () => no(new Error('stopped'));
    r.worker.onmessage = e => { r.stop = null; if (e.data.error || e.data.result.heap > 3e8) stopReader(side); e.data.error ? no(new Error(e.data.error)) : yes(e.data.result); };
    r.worker.onerror = e => { e.preventDefault?.(); r.stop = null; stopReader(side); no(new Error('The STEP reader stopped before it finished. Check your connection and add the file again. If it stops again, the file may be too big for this browser.')); };
    r.worker.postMessage({ id: 1, buffer }, [buffer]);
  });
}

async function readFile(file, side, scale, many) {
  const buffer = await file.arrayBuffer(), kind = kindOf(file.name, buffer), name = file.name.replace(/\.[^.]+$/, '');
  if (kind === 'stl') return partsFromStl(buffer, name, scale);
  const began = Date.now();
  const tick = setInterval(() => { const s = Math.round((Date.now() - began) / 1000); label(side, `Reading${many ? ' ' + file.name : ''}, ${s} s`); if (s === 12) $('note').textContent = 'Boards with many parts can take a minute or more to read. You can leave this open, or choose another file to stop.'; }, 500);
  try { const r = await readStepFor(side, buffer); return partsFromStep(r, name, new Uint8Array(r.buffer)); } finally { clearInterval(tick); }
}

// What is worth knowing about the board file. It stays on show while the case is added.
function advice() {
  const parts = state.parts.board;
  if (!parts) return '';
  if (parts.length === 1) return 'This file holds one single piece, so it is either a bare board or parts that can\'t be named one by one. Check that the parts show in the picture.';
  const away = offBoard(parts), n = away.length;
  return n ? `${n} part${n > 1 ? 's sit' : ' sits'} beside the board, not on it: ${away.slice(0, 6).join(', ')}${n > 6 ? ' and more' : ''}. If ${n > 1 ? 'they are spares' : 'it is a spare'} left in the design, remove ${n > 1 ? 'them' : 'it'} in your board program and export again. Until then the line-up may be off.` : '';
}

function notes() {
  const said = [advice()], b = state.parts.board, c = state.parts.case;
  if (c && state.caseFiles > 1) said.push(`Added ${state.caseFiles} files as the case. The board goes under Board.`);
  if (b && c) {
    const sb = boxOf(b).getSize(new THREE.Vector3()).toArray().sort((x, y) => x - y), sc = boxOf(c).getSize(new THREE.Vector3()).toArray().sort((x, y) => x - y);
    if (sc.every((v, i) => v < sb[i] * 0.98)) said.push('The case is smaller than the board. If the two files are the wrong way round, add each one on the other side.');
  }
  return said.filter(Boolean).join(' ');
}
const turnOf = { board: 0, case: 0 };
function leaveExample() { state.sample = false; document.querySelector('aside').classList.remove('sample'); }
async function load(side, files, scale) {
  files = [...files];
  if (!files.length) return;
  if (side === 'board' && files.length > 1) return trouble('Add one board file at a time. Files for the case go under Case.');
  const mine = ++turnOf[side];
  stopReader(side);
  trouble(''); $('note').textContent = ''; setMatch(false); setDrag(false);
  if (state.sample) {                              // the example makes way for real files
    leaveExample(); state.parts = { board: null, case: null }; state.files = { board: '', case: '' };
    show('board'); show('case'); label('board'); label('case');
  }
  if (state.box) {                                 // the box was made to suit the board that was there
    if (side === 'board') { ++turnOf.case; state.parts.case = null; state.files.case = ''; show('case'); label('case'); }
    else { state.plugs.forEach(p => { p.on = true; }); plugsChanged(); }
    state.box = null;
  }
  if (side === 'case') $('boxed').open = false;
  round++; state.parts[side] = null; show(side); report(null); drawFloor(); $('place').hidden = true;
  setVerdict(`Reading the ${side}`);
  label(side, 'Reading');
  let file;
  try {
    const parts = [];
    for (file of files) {
      const got = await readFile(file, side, scale, files.length > 1), base = file.name.replace(/\.[^.]+$/, '');
      for (const q of got) {                       // case pieces get names that say which file they came from
        if (side === 'case') q.name = q.name.replace(/^Part (?=\d+$)/, 'Case piece ');
        if (files.length > 1) q.name = got.length === 1 ? base : `${base} (${q.name.replace(/^Case piece/, 'piece')})`;
      }
      parts.push(...got);
    }
    if (mine !== turnOf[side]) return;
    state.parts[side] = parts;
    state.files[side] = files.map(f => f.name).join(', ');
    if (side === 'case') state.caseFiles = files.length;
    label(side, `${state.files[side]}, ${parts.length} part${parts.length > 1 ? 's' : ''}`);
    await checker({ op: 'load', side, parts: parts.map(p => ({ name: p.name, meshes: p.meshes.map(m => ({ positions: m.positions, normals: m.normals, indices: m.indices })) })) });
    if (mine !== turnOf[side]) return;
    show(side);
    $('note').textContent = notes();
    if (side === 'board') { fillBox(); $('export').open = false; }
    await arrange();
  } catch (err) {
    if (mine !== turnOf[side]) return;
    state.parts[side] = null; label(side); report(null);
    const text = (files.length > 1 && file ? file.name + ': ' : '') + err.message;
    if (err.scale) trouble(text, `Read it as ${err.scale === 25.4 ? 'inches' : 'metres'}`, () => load(side, files, err.scale)); else trouble(text);
  }
}

// ---------- a plain box in place of a case file ----------

const BOX = { l: 'boxl', w: 'boxw', h: 'boxh', u: 'boxu' };
let boxTyped = false;                            // sizes the visitor typed are kept when another board is added
function fillBox() {
  if (boxTyped) return;
  const s = boxPlan(state.parts.board).least;
  for (const k in BOX) $(BOX[k]).value = s[k];
  $('boxsay').textContent = 'Type the inside size of your box, in mm. The numbers here are the smallest box that clears your board and its parts by 1 mm, with the board in the middle.';
}
for (const id of Object.values(BOX)) {
  commaIsPoint($(id));
  $(id).oninput = () => { boxTyped = true; };
  $(id).onkeydown = e => { if (e.key === 'Enter') useBox(); };
}
async function useBox() {
  if (state.sample || !state.parts.board) return trouble(turnOf.board && !state.sample && /^Reading/.test($('boardname').textContent) ? 'The board is still being read. Try again when it is done.' : 'Add your board first, then check it in the box.');
  const size = {};
  for (const k in BOX) {
    const i = $(BOX[k]), v = i.valueAsNumber;
    if (!(v >= +i.min && v <= +i.max)) { i.focus(); return trouble(`Type a size from ${i.min} to ${i.max} mm in each box.`); }
    size[k] = v;
  }
  if (size.u >= size.h) return trouble('The space under the board has to be less than the height of the box.');
  const mine = ++turnOf.case;
  stopReader('case'); trouble(''); setMatch(false); setDrag(false); round++;
  if (!state.box) state.plugs.forEach(p => { p.on = false; });   // a plain box has no openings, so every plug would read as blocked
  state.box = size; state.parts.case = boxParts(size);
  state.files.case = `plain box, ${size.l} × ${size.w} × ${size.h} mm inside, ${size.u} mm under the board`;
  label('case', state.files.case); $('note').textContent = notes();
  try {
    await checker({ op: 'load', side: 'case', parts: state.parts.case });
    if (mine !== turnOf.case) return;
    show('case'); listPlugs(); drawPlugs();
    await arrange();
    if (matchMedia('(max-width:760px)').matches) toView();
  } catch (err) { if (mine === turnOf.case) trouble(err.message); }
}
$('boxgo').onclick = useBox;

async function arrange() {
  setCutReset(); drawFloor();
  if (!both()) {
    takeMatrix(new THREE.Matrix4().toArray()); moved(false); frame();
    setVerdict(state.parts.board ? 'Now add the case' : 'Now add the board');
    $('sub').textContent = state.parts.board ? 'No case file yet? Type in the inside size of a box instead.' : '';
    if (state.parts.board) $('boxed').open = true;
    return;
  }
  const mine = ++round;
  setVerdict('Lining them up'); $('sub').textContent = '';
  let line;
  if (state.box) line = { matrix: placeInBox(state.parts.board, state.box), confidence: 'high', how: 'The board is in the middle of the box, with the space you typed under it. Where a socket meets a wall, the box needs an opening there.', alternatives: [] };
  else try { line = await checker({ op: 'lineup' }); }
  catch { line = { matrix: centred(), confidence: 'low', how: 'The board was put in the middle of the case. Move it to where it should sit.', alternatives: [] }; }
  if (mine !== round) return;
  // Files drawn together in one place: always offer that place, so a wrong guess can be undone in one click.
  const filed = new THREE.Matrix4().toArray(), options = [line, ...line.alternatives];
  if (!state.box && boxOf(state.parts.board).intersectsBox(boxOf(state.parts.case)) && !options.some(o => o.matrix.every((v, i) => Math.abs(v - filed[i]) < 0.01)))
    line.alternatives.push({ matrix: filed, how: 'The board where your files put it.' });
  state.line = line; $('place').hidden = false;
  use(line, true);
  frame();
}
function centred() {
  return new THREE.Matrix4().makeTranslation(boxOf(state.parts.case).getCenter(new THREE.Vector3()).sub(state.centre)).toArray();
}
function use(option, fresh) {
  if (fresh) state.undo = []; else remember();
  takeMatrix(option.matrix); state.start = spot();
  if (state.box) agreed = { line: state.line, start: state.start };   // the visitor said where the board sits, so there is nothing to confirm
  ways(option);
  if (fresh) $('altbox').open = state.line.confidence !== 'high';
  moved();
}
// Says which way the board was put and offers the others.
function ways(option) {
  state.option = option;
  const line = state.line, sure = line.confidence === 'high';
  $('how').textContent = option.how + (option === line && !sure ? ' Check it looks right.' : '');
  const others = [line, ...line.alternatives].filter(o => o !== option);
  const names = others.map(o => o === line ? 'Back to the first guess' : 'Try: ' + o.how.replace(/\.$/, ''));
  $('alts').replaceChildren(...others.map((o, i) => {
    const same = names.filter(n => n === names[i]).length > 1 ? `, option ${names.slice(0, i + 1).filter(n => n === names[i]).length}` : '';
    return el('button', { type: 'button', textContent: names[i] + same, onclick: () => use(o) });
  }));
  $('altbox').hidden = !others.length;
}
const setCutReset = () => { $('cut').value = 100; setCut(); };

const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
for (const side of ['board', 'case']) {
  $(side + 'file').onchange = e => { load(side, e.target.files); e.target.value = ''; };
}
document.querySelectorAll('[data-side]').forEach(z => {
  z.addEventListener('dragover', e => { if (!hasFiles(e)) return; e.preventDefault(); z.classList.add('over'); });
  z.addEventListener('dragleave', () => z.classList.remove('over'));
  z.addEventListener('drop', e => { e.preventDefault(); z.classList.remove('over'); load(z.dataset.side, e.dataTransfer.files); });
});
$('own').onclick = () => { $('files').scrollIntoView({ block: 'nearest' }); $('boardfile').click(); };
if (navigator.share && matchMedia('(pointer: coarse)').matches) {   // board files are rarely on a phone
  $('share').hidden = false;
  $('share').onclick = () => navigator.share({ title: 'PCB Fit Check', url: 'https://pcbfitcheck.com/' }).catch(() => {});
}
let leaving;
addEventListener('dragover', e => { if (!hasFiles(e)) return; e.preventDefault(); clearTimeout(leaving); $('drop').hidden = false; leaving = setTimeout(() => { $('drop').hidden = true; }, 250); });
addEventListener('drop', e => { if (hasFiles(e)) e.preventDefault(); $('drop').hidden = true; });

// ---------- start with the example ----------

// Inside Claude's artifact viewer the page can keep its place across reloads. Anywhere else this does nothing.
const hot = window.claude?.hot;
hot?.snapshot(() => ({ clear: $('clear').value, at: state.sample && both() ? wholeMatrix().toArray() : null }));
async function example(saved) {
  if (saved?.clear) $('clear').value = saved.clear;
  setGhost(true); resize();
  try {
    const raw = await (await fetch('sample.json')).json();
    if (!state.sample) return;
    for (const side of ['board', 'case']) {
      state.parts[side] = raw[side].map(p => ({ name: p.name, meshes: p.meshes.map(m => ({ positions: new Float32Array(m.p), normals: new Float32Array(m.n), indices: new Uint32Array(m.i), color: m.c })) }));
      state.files[side] = raw.files[side];
      show(side);
    }
    takeMatrix(new THREE.Matrix4().toArray()); state.start = spot();
    moved(false); drawFloor(); frame();
    const mine = turnOf.board + turnOf.case;
    for (const side of ['board', 'case']) await checker({ op: 'load', side, parts: state.parts[side] });
    if (mine !== turnOf.board + turnOf.case) return;
    await arrange();
    if (saved?.at) { takeMatrix(saved.at); moved(); }
  } catch (err) { if (state.sample) { report(null); trouble('The example could not be loaded, but you can still add your own files. ' + err.message); } }
}
hot?.ready ? hot.ready(example) : example(hot?.data);
