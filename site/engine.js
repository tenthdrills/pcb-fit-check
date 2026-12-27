// Clash engine. No page code in here, so the tests can run it directly.
// All lengths are millimetres. Matrices are column-major 4x4, as in three.js.
//
// How a move is found: along a straight line through part and case, the shifts that still overlap can be
// read off exactly. Enough such lines give the shortest shift that could be free; a real solid overlap test
// then has to come back empty before that shift is reported. If it doesn't, the overlap it found adds lines.

export const CONTACT = 0.02;   // overlaps smaller than this are treated as touching
const REACH = 5;               // how far to look for a move that clears a clash
const VOL = 1e-9;              // mm³ below which an overlap is rounding noise
const STEP = 0.001;            // a reported move is at most this much longer than needed
const EASE = 0.05;             // a move that slides along a touching face must save at least this much

const DIRS = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
export const dirName = i => ['+X','−X','+Y','−Y','+Z','−Z'][i];
const ROUND = [];                              // 26 directions spread around a point
for (const x of [-1,0,1]) for (const y of [-1,0,1]) for (const z of [-1,0,1]) if (x || y || z) ROUND.push(unit([x,y,z]));
const ASIDE = [[0,0],[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]] // sideways nudges no longer than CONTACT
  .map(([a, b]) => { const l = (Math.hypot(a, b) || 1) / (CONTACT + 1e-6); return [a / l, b / l]; });

function unit(v) { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0]/l, v[1]/l, v[2]/l]; }
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const plus = (a, b, k = 1) => [a[0] + b[0]*k, a[1] + b[1]*k, a[2] + b[2]*k];
const grow = (b, d) => ({ min: b.min.map(v => v - d), max: b.max.map(v => v + d) });
const shift = (b, v) => ({ min: plus(b.min, v), max: plus(b.max, v) });
const apart = (a, b) => [0,1,2].some(i => a.min[i] > b.max[i] || b.min[i] > a.max[i]);
const around = list => ({ min: [0,1,2].map(i => Math.min(...list.map(b => b.min[i]))), max: [0,1,2].map(i => Math.max(...list.map(b => b.max[i]))) });

// ---------- plain triangles: quick "is anything near" tests and straight lines through a solid ----------

const BLOCK = 16;
function triangles(p, idx) {                   // neighbours in the list are neighbours in space, so boxes around 16 of them work well
  const n = idx.length / 3, boxes = new Float64Array(Math.ceil(n / BLOCK) * 6);
  for (let b = 0; b * BLOCK < n; b++) {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = b * BLOCK * 3, e = Math.min(n, (b + 1) * BLOCK) * 3; i < e; i++) {
      const k = idx[i] * 3, x = p[k], y = p[k+1], z = p[k+2];
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    boxes.set([x0, y0, z0, x1, y1, z1], b * 6);
  }
  return { p, idx, n, boxes };
}
const known = new WeakMap();                   // solid -> its triangles (ordinary memory, goes when the solid goes)
function trianglesOf(m) {
  let t = known.get(m);
  if (!t) { const g = m.getMesh(); known.set(m, t = triangles(Float64Array.from(takeXYZ(g)), g.triVerts.slice())); }
  return t;
}
function placed(t, m) {
  const s = t.p, p = new Float64Array(s.length);
  for (let i = 0; i < s.length; i += 3) {
    const x = s[i], y = s[i+1], z = s[i+2];
    p[i] = m[0]*x + m[4]*y + m[8]*z + m[12]; p[i+1] = m[1]*x + m[5]*y + m[9]*z + m[13]; p[i+2] = m[2]*x + m[6]*y + m[10]*z + m[14];
  }
  return triangles(p, t.idx);
}
const boxOf = t => { const b = { min: [Infinity,Infinity,Infinity], max: [-Infinity,-Infinity,-Infinity] };
  for (let i = 0; i < t.boxes.length; i += 6) for (let k = 0; k < 3; k++) { b.min[k] = Math.min(b.min[k], t.boxes[i+k]); b.max[k] = Math.max(b.max[k], t.boxes[i+3+k]); }
  return b; };

// Blocks of triangles that meet a box. axis: ignore that direction, i.e. take everything above and below too.
function near(t, box, axis = -1) {
  const { boxes } = t, out = [], lo = box.min.slice(), hi = box.max.slice();
  if (axis >= 0) { lo[axis] = -Infinity; hi[axis] = Infinity; }
  const [x0, y0, z0] = lo, [x1, y1, z1] = hi;
  for (let o = 0; o < boxes.length; o += 6)
    if (!(boxes[o] > x1 || boxes[o+3] < x0 || boxes[o+1] > y1 || boxes[o+4] < y0 || boxes[o+2] > z1 || boxes[o+5] < z0)) out.push(o / 6);
  return out;
}
// Does any triangle come near a box?
function surfaceNear(t, box) {
  const { p, idx, n } = t, [x0, y0, z0] = box.min, [x1, y1, z1] = box.max;
  for (const b of near(t, box)) for (let i = b * BLOCK, e = Math.min(n, i + BLOCK); i < e; i++) {
    const a = idx[3*i]*3, c = idx[3*i+1]*3, d = idx[3*i+2]*3;
    if (!((p[a] > x1 && p[c] > x1 && p[d] > x1) || (p[a] < x0 && p[c] < x0 && p[d] < x0) ||
          (p[a+1] > y1 && p[c+1] > y1 && p[d+1] > y1) || (p[a+1] < y0 && p[c+1] < y0 && p[d+1] < y0) ||
          (p[a+2] > z1 && p[c+2] > z1 && p[d+2] > z1) || (p[a+2] < z0 && p[c+2] < z0 && p[d+2] < z0))) return true;
  }
  return false;
}

// Where a line along an axis is inside the solid: [from, to, from, to, ...]. null if the line can't be read safely.
function inside(t, list, axis, u, v) {
  const { p, idx, boxes } = t, B = (axis + 1) % 3, C = (axis + 2) % 3, at = [];
  const side = (i, j) => {                     // same answer for both triangles that share an edge
    if (i > j) return -side(j, i);
    const s = (p[3*j+B] - p[3*i+B]) * (v - p[3*i+C]) - (p[3*j+C] - p[3*i+C]) * (u - p[3*i+B]);
    return s === 0 ? 1e-300 : s;
  };
  for (const o of list) if (boxes[6*o+B] <= u && boxes[6*o+3+B] >= u && boxes[6*o+C] <= v && boxes[6*o+3+C] >= v) for (let n = o * BLOCK, e = Math.min(t.n, n + BLOCK); n < e; n++) {
    const i = idx[3*n], j = idx[3*n+1], k = idx[3*n+2];
    const bi = p[3*i+B], bj = p[3*j+B], bk = p[3*k+B], ci = p[3*i+C], cj = p[3*j+C], ck = p[3*k+C];
    if ((bi > u && bj > u && bk > u) || (bi < u && bj < u && bk < u) || (ci > v && cj > v && ck > v) || (ci < v && cj < v && ck < v)) continue;
    const a = side(i, j), b = side(j, k), c = side(k, i);
    if (a > 0 !== b > 0 || b > 0 !== c > 0) continue;
    const wi = p[3*i+axis], wj = p[3*j+axis], wk = p[3*k+axis], w = (b * wi + c * wj + a * wk) / (a + b + c);
    at.push([Math.min(Math.max(w, Math.min(wi, wj, wk)), Math.max(wi, wj, wk)), a > 0 ? -1 : 1]);
  }
  at.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const out = [];
  let depth = 0;
  for (const [w, s] of at) {
    if (depth <= 0 && depth + s > 0) out.push(w);
    if (depth > 0 && depth + s <= 0) out.push(w);
    depth += s;
  }
  return depth === 0 ? out : null;
}
// Is a point inside the solid? Asks along all three axes; undefined if they disagree.
function holds(t, q) {
  let yes = 0, no = 0;
  for (let a = 0; a < 3; a++) {
    const s = inside(t, near(t, { min: q, max: q }, a), a, q[(a+1)%3], q[(a+2)%3]);
    if (!s) continue;
    let hit = false;
    for (let i = 0; i < s.length; i += 2) hit ||= q[a] > s[i] && q[a] < s[i+1];
    hit ? yes++ : no++;
  }
  return yes && !no ? true : no && !yes ? false : undefined;
}

// ---------- files to solids ----------

function weld(pos, idx, tol) {                 // joins points closer than tol, also across cell borders
  const n = pos.length / 3, cell = tol * 8, size = 1 << Math.ceil(Math.log2(n * 2 + 2));
  const head = new Int32Array(size).fill(-1), next = [], out = [], remap = new Uint32Array(n);
  const slot = (x, y, z) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & (size - 1);
  for (let i = 0; i < n; i++) {
    const x = pos[3*i], y = pos[3*i+1], z = pos[3*i+2];
    let v = -1;
    const X = Math.floor((x + tol) / cell), Y = Math.floor((y + tol) / cell), Z = Math.floor((z + tol) / cell);
    for (let a = Math.floor((x - tol) / cell); a <= X && v < 0; a++) for (let b = Math.floor((y - tol) / cell); b <= Y && v < 0; b++)
      for (let c = Math.floor((z - tol) / cell); c <= Z && v < 0; c++) for (let j = head[slot(a, b, c)]; j >= 0; j = next[j])
        if (Math.abs(out[3*j] - x) <= tol && Math.abs(out[3*j+1] - y) <= tol && Math.abs(out[3*j+2] - z) <= tol) { v = j; break; }
    if (v < 0) {
      v = out.length / 3; out.push(x, y, z);
      const s = slot(Math.floor(x / cell), Math.floor(y / cell), Math.floor(z / cell));
      next.push(head[s]); head[s] = v;
    }
    remap[i] = v;
  }
  return { pos: new Float32Array(out), tri: tidy(idx, remap), all: idx.map(i => remap[i]) };
}
// Drops collapsed and repeated triangles, and pairs of triangles that lie back to back.
function tidy(idx, remap) {
  const seen = new Map();
  for (let i = 0; i < idx.length; i += 3) {
    let a = remap[idx[i]], b = remap[idx[i+1]], c = remap[idx[i+2]];
    if (a === b || b === c || a === c) continue;
    while (a > b || a > c) [a, b, c] = [b, c, a];
    const turned = b > c, k = turned ? a + ',' + c + ',' + b : a + ',' + b + ',' + c, s = seen.get(k);
    if (!s) seen.set(k, { t: [a, b, c], way: turned ? -1 : 1, both: false });
    else if (s.way !== (turned ? -1 : 1)) s.both = true;
  }
  const tri = [];
  for (const s of seen.values()) if (!s.both) tri.push(...s.t);
  return new Uint32Array(tri);
}

// Splits triangles into closed shells, each with its triangles facing one way. open counts the shells that don't close.
function shells(pos, tri) {
  const n = tri.length / 3, V = pos.length / 3, edges = new Map(), done = new Uint8Array(n), out = [];
  const key = (a, b) => a < b ? a * V + b : b * V + a;
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
    const e = key(tri[3*i+k], tri[3*i+(k+1)%3]), l = edges.get(e);
    l ? l.push(i) : edges.set(e, [i]);
  }
  const uses = (i, a, b) => { for (let k = 0; k < 3; k++) if (tri[3*i+k] === a && tri[3*i+(k+1)%3] === b) return true; return false; };
  let open = 0;
  for (let s = 0; s < n; s++) {
    if (done[s]) continue;
    const mine = [s], turn = [false]; done[s] = 1;
    let closed = true;
    const which = new Map([[s, false]]);
    for (let q = 0; q < mine.length; q++) {
      const i = mine[q], t = which.get(i);
      for (let k = 0; k < 3; k++) {
        const a = tri[3*i+k], b = tri[3*i+(k+1)%3], l = edges.get(key(a, b));
        if (l.length === 1) closed = false;
        if (l.length !== 2) continue;
        const j = l[0] === i ? l[1] : l[0], flip = uses(j, a, b) !== t;
        if (which.has(j)) { if (which.get(j) !== flip) closed = false; continue; }   // one-sided strip
        which.set(j, flip); done[j] = 1; mine.push(j); turn.push(flip);
      }
    }
    if (turn.filter(Boolean).length * 2 > mine.length) for (let q = 0; q < turn.length; q++) turn[q] = !turn[q];
    const f = new Uint32Array(mine.length * 3), ends = new Map();
    let vol = 0;
    const box = { min: [Infinity,Infinity,Infinity], max: [-Infinity,-Infinity,-Infinity] }, o = tri[3*s]*3;
    mine.forEach((i, q) => {
      const a = tri[3*i], b = tri[3*i + (turn[q] ? 2 : 1)], c = tri[3*i + (turn[q] ? 1 : 2)];
      f.set([a, b, c], 3*q);
      for (const [x, y] of [[a,b],[b,c],[c,a]]) { const e = key(x, y); ends.set(e, (ends.get(e) || 0) + (x < y ? 1 : -1)); }
      const g = v => [pos[3*v] - pos[o], pos[3*v+1] - pos[o+1], pos[3*v+2] - pos[o+2]], A = g(a), Q = g(b), R = g(c);
      vol += (A[0]*(Q[1]*R[2]-Q[2]*R[1]) + A[1]*(Q[2]*R[0]-Q[0]*R[2]) + A[2]*(Q[0]*R[1]-Q[1]*R[0])) / 6;
      for (const v of [a, b, c]) for (let k = 0; k < 3; k++) { box.min[k] = Math.min(box.min[k], pos[3*v+k]); box.max[k] = Math.max(box.max[k], pos[3*v+k]); }
    });
    for (const v of ends.values()) if (v) closed = false;
    if (!closed) open++;
    else if (Math.abs(vol) > 1e-9) out.push({ tri: f, vol, box, turned: false });
  }
  return { list: out, open };
}
const turnRound = f => { const g = f.slice(); for (let i = 0; i < g.length; i += 3) { g[i+1] = f[i+2]; g[i+2] = f[i+1]; } return g; };

// One solid from closed shells. The outermost shell of each body must face outwards; a shell inside it that faces
// the other way is a hollow, one that faces the same way is a second body. Works for files that are inside out,
// also when only some of their bodies are. some: accept a mesh of which part doesn't close, and leave that part out.
function solidify(M, pos, tri, some) {
  const { list, open } = shells(pos, tri);
  if ((open && !some) || !list.length) return null;
  list.sort((a, b) => Math.abs(b.vol) - Math.abs(a.vol));
  const bodies = [], P = Float64Array.from(pos);
  for (const s of list) {
    const at = [];                             // middles of some of its triangles
    for (let i = 0; i < s.tri.length; i += 3 * Math.ceil(s.tri.length / 60)) at.push([0,1,2].map(k => (pos[3*s.tri[i]+k] + pos[3*s.tri[i+1]+k] + pos[3*s.tri[i+2]+k]) / 3));
    s.out = s.vol > 0;
    for (const o of list) {                    // the smallest shell around this one wins, as the list runs from big to small
      if (o === s) break;
      if ([0,1,2].some(i => s.box.min[i] < o.box.min[i] || s.box.max[i] > o.box.max[i])) continue;
      o.look ||= triangles(P, o.out0 ? o.tri : turnRound(o.tri));
      const said = at.map(q => holds(o.look, q));   // when in doubt it is a body of its own, not a hollow
      if (said.includes(true) && !said.includes(false)) s.up = o;
    }
    s.out0 = s.vol > 0;
    if (s.up) { s.turned = s.up.turned; if (s.turned) s.out = !s.out; }
    else if (!s.out) { s.out = true; s.turned = true; }
    if (!s.out && !(s.up && s.up.out)) s.out = true;
    const f = s.out === s.out0 ? s.tri : turnRound(s.tri);
    if (s.out) bodies.push(s.body = [f]); else s.up.body.push(f);
  }
  const made = [];
  try {
    for (const b of bodies) {
      const all = new Uint32Array(b.reduce((n, f) => n + f.length, 0));
      let o = 0; for (const f of b) { all.set(f, o); o += f.length; }
      const m = build(M, pos, all);
      if (!m) return null;
      made.push(m);
    }
    if (made.length === 1) return made.pop();
    const u = M.Manifold.union(made);
    if (u.status() !== 'NoError' || u.isEmpty()) { u.delete(); return null; }
    return u;
  } finally { made.forEach(m => m.delete()); }
}
function build(M, pos, tri) {
  let m;
  try { m = new M.Manifold(new M.Mesh({ numProp: 3, vertProperties: pos, triVerts: tri })); } catch { return null; }
  if (m.status() !== 'NoError' || !(m.volume() > 0)) { m.delete(); return null; }
  return m;
}
function asGiven(M, pos, tri) {                // odd meshes that only the solid library can sort out
  const m = build(M, pos, tri);
  if (!m) return null;
  const parts = m.decompose(), odd = parts.some(p => p.volume() < 0);
  parts.forEach(p => p.delete());
  if (odd) { m.delete(); return null; }        // can't tell a hollow from a body that is inside out
  return m;
}
function closeCracks(M, w) {                   // joins loose edges that lie on top of each other
  const mesh = new M.Mesh({ numProp: 3, vertProperties: w.pos, triVerts: w.tri });
  if (!mesh.merge()) return null;
  const remap = new Uint32Array(w.pos.length / 3).map((_, i) => i);
  mesh.mergeFromVert.forEach((v, i) => { remap[v] = mesh.mergeToVert[i]; });
  for (let i = 0; i < remap.length; i++) { let v = remap[i]; for (let k = 0; k < 50 && remap[v] !== v; k++) v = remap[v]; remap[i] = v; }
  return { pos: w.pos, tri: tidy(w.tri, remap) };
}

// Turns a triangle mesh into a solid. exact=false means a simplified outline was used instead, or with partial only some of its bodies.
export function solidFrom(M, mesh, allowHull) {
  const pos = Float32Array.from(mesh.positions), idx = Uint32Array.from(mesh.indices);
  if (!idx.length || !pos.every(Number.isFinite)) return null;
  for (const tol of [1e-5, 1e-4, 1e-3]) {
    const w = weld(pos, idx, tol);
    if (!w.tri.length) continue;
    const joined = () => { const c = closeCracks(M, w); return c && solidify(M, c.pos, c.tri); };
    const m = solidify(M, w.pos, w.tri) || joined() || asGiven(M, w.pos, w.all) || asGiven(M, w.pos, turnRound(w.all));
    if (m) return { m, exact: true };
  }
  if (allowHull) {
    const w = weld(pos, idx, 1e-4), pts = [];
    for (let i = 0; i < w.pos.length; i += 3) pts.push([w.pos[i], w.pos[i+1], w.pos[i+2]]);
    let m;
    try { m = M.Manifold.hull(pts); } catch { return null; }
    if (m.status() === 'NoError' && m.volume() > 0) return { m, exact: false };
    m.delete();                                // flat or empty
    return null;
  }
  const w = weld(pos, idx, 1e-4), m = solidify(M, w.pos, w.tri, true);
  return m && { m, exact: false, partial: true };   // the bodies that do close; the rest counts as missing
}

// parts: [{name, meshes:[{positions, indices}]}] -> the same list with solids.
// missing: shapes that could not be read, fully or in part, so something is not checked. exact=false: a simplified outline
// is checked instead (board), or only the bodies of a mesh that close (case).
export function prepare(M, parts, isBoard) {
  return parts.map(p => {
    const solids = [];
    let exact = true, missing = 0;
    for (const mesh of p.meshes) {
      let s = null;
      try { s = solidFrom(M, mesh, isBoard); } catch { /* unreadable shape: counted as missing */ }
      if (s) { trianglesOf(s.m); solids.push(s.m); exact &&= s.exact; }
      if (!s || s.partial) missing++;
    }
    if (!solids.length && !missing) missing = 1;
    return { name: p.name, solids, exact, missing };
  });
}
export const dispose = parts => parts.forEach(p => p.solids.splice(0).forEach(s => {
  for (const c of cuts.get(s)?.values() || []) c.delete();
  cuts.delete(s);
  s.delete();
}));

// Every overlap test costs time for the whole of both solids. So a detailed case is cut into the blocks that are
// asked for. The cuts stay with the case solid, for the next check, until dispose.
const cuts = new WeakMap(), DETAILED = 4000, MOST = 80;
function cutter(M, m, t, box, overlap) {
  if (t.n < DETAILED) return () => m;
  if (!cuts.has(m)) cuts.set(m, new Map());
  const have = cuts.get(m), size = box.max.map((v, i) => v - box.min[i]), cell = Math.max(5, ...size.map(v => v / 8));
  return near => {                             // near: box that has to lie well inside the block
    const lo = near.min.map((v, i) => Math.floor((v - 0.2 - box.min[i]) / cell)), hi = near.max.map((v, i) => Math.ceil((v + 0.2 - box.min[i]) / cell));
    const share = size.reduce((s, v, i) => s * Math.min(1, Math.max(0, Math.min(v, hi[i] * cell) - Math.max(0, lo[i] * cell)) / v), 1);
    if (share > 0.4) return m;
    const key = lo + '|' + hi;
    let c = have.get(key);
    if (c) have.delete(key);                   // put it back at the end: the oldest go first
    else {
      const cube = M.Manifold.cube(hi.map((v, i) => (v - lo[i]) * cell)), at = cube.translate(lo.map((v, i) => box.min[i] + v * cell));
      try { c = overlap(m, at); } finally { cube.delete(); at.delete(); }
    }
    have.set(key, c);
    return c;
  };
}
function trim(m) {
  const have = cuts.get(m);
  if (have) for (const [k, c] of have) { if (have.size <= MOST) break; c.delete(); have.delete(k); }
}

// ---------- the check ----------

// opts: {clearance}. Returns clashes, tight and touching parts, and one move for the whole board if there is one.
// unchecked lists every part, of the board or the case, that has shapes which could not be checked.
export function check(M, board, cas, matrix, opts = {}) {
  const clearance = Number(opts.clearance ?? 0.2);
  if (!(clearance >= 0 && clearance < Infinity)) throw new Error('The clearance has to be a number of millimetres.');
  matrix = Array.from(matrix);
  if (matrix.length !== 16 || !matrix.every(Number.isFinite)) throw new Error('The board position is not valid.');
  const trash = [], keep = m => (trash.push(m), m);
  const overlap = (a, b) => {                  // never let a failed overlap test pass as "no overlap"
    const x = a.intersect(b), s = x.status();
    if (s !== 'NoError') { x.delete(); throw new Error('The overlap test failed (' + s + ').'); }
    return x;
  };
  try {
    const caseSolids = cas.flatMap((c, ci) => c.solids.map(m => { const t = trianglesOf(m), box = boxOf(t); return { m, ci, t, box, at: cutter(M, m, t, box, overlap) }; }));
    const items = board.flatMap((p, pi) => p.solids.map(s => {
      const t = placed(trianglesOf(s), matrix);
      let m; return { pi, t, box: boxOf(t), get m() { return m ||= keep(s.transform(matrix)); } };
    }));

    // The part of one solid, moved by v, that is inside one case solid. null if none.
    const common = (it, c, v) => {
      const box = v ? shift(it.box, v) : it.box;
      if (apart(box, c.box)) return null;
      if (!surfaceNear(c.t, box)) {  // no case surface near: wholly in the air or wholly in the wall
        const q = [it.t.p[0], it.t.p[1], it.t.p[2]];
        if (holds(c.t, v ? plus(q, v) : q) === false) return null;
      }
      const a = v ? it.m.translate(v) : it.m;
      try {
        const x = overlap(a, c.at(box));
        if (x.volume() > VOL) return x;
        x.delete(); return null;
      } finally { if (v) a.delete(); }
    };

    // Points well inside the outline of an overlap as seen along an axis: middle and corners of its triangles.
    const spots = (x, axis, most) => {
      const { p, idx } = x, B = (axis + 1) % 3, C = (axis + 2) % 3, list = [];
      for (let i = 0; i < idx.length; i += 3) {
        const [a, b, c] = [idx[i]*3, idx[i+1]*3, idx[i+2]*3];
        const area = Math.abs((p[b+B]-p[a+B]) * (p[c+C]-p[a+C]) - (p[b+C]-p[a+C]) * (p[c+B]-p[a+B]));
        if (area > 1e-12) list.push([area, a, b, c]);
      }
      if (list.length > most) { list.sort((a, b) => b[0] - a[0]); const rest = list.splice(most / 2), k = rest.length / (most / 2); for (let i = 0; i < most / 2; i++) list.push(rest[Math.floor(i * k)]); }
      return list.flatMap(([, a, b, c]) => [[1/3,1/3,1/3],[.98,.01,.01],[.01,.98,.01],[.01,.01,.98]].map(([r, s, t]) => [r*p[a+B] + s*p[b+B] + t*p[c+B], r*p[a+C] + s*p[b+C] + t*p[c+C]]));
    };
    const plane = (pts, axis, d = 0) => {      // box around such points, endless along the axis
      const b = { min: [0,0,0], max: [0,0,0] }, B = (axis + 1) % 3, C = (axis + 2) % 3;
      b.min[axis] = -Infinity; b.max[axis] = Infinity;
      for (const [k, i] of [[B, 0], [C, 1]]) { b.min[k] = Infinity; b.max[k] = -Infinity; for (const q of pts) { b.min[k] = Math.min(b.min[k], q[i] - d); b.max[k] = Math.max(b.max[k], q[i] + d); } }
      return b;
    };

    // Shortest straight move that clears a set of solids; see the top of this file.
    const clearing = (set, seeds) => {
      const order = set.slice(), told = [[], [], []];                       // told: lines already drawn, per axis
      const taken = [0,1,2].map(() => ASIDE.map(() => []));                 // shifts known to overlap, per axis and nudge
      const learn = (axis, line, nudges) => {
        const { it, pts } = line, region = plane(pts, axis, CONTACT * 2), mine = near(it.t, region, axis);
        const walls = caseSolids.map(c => [c, near(c.t, region, axis)]).filter(w => w[1].length);
        for (const [u, v] of pts) {
          const solid = walls.map(([c, l]) => inside(c.t, l, axis, u, v)).filter(s => s?.length);
          if (solid.length) for (const n of nudges) {
            const a = inside(it.t, mine, axis, u - ASIDE[n][0], v - ASIDE[n][1]);
            if (a) for (let i = 0; i < a.length; i += 2) for (const b of solid) for (let j = 0; j < b.length; j += 2) {
              const lo = b[j] - a[i+1], hi = b[j+1] - a[i];
              if (hi > -REACH && lo < REACH) taken[axis][n].push([lo, hi]);
            }
          }
        }
      };
      const free = (list, sign) => {           // first shift in this direction that no line rules out
        const l = list.map(([a, b]) => sign > 0 ? [a, b] : [-b, -a]).sort((a, b) => a[0] - b[0]);
        let t = 0;
        for (const [a, b] of l) { if (a > t + STEP * 1.5) break; if (b > t) t = b; }
        return t;
      };
      const search = (nudges, cap) => {
        const ways = DIRS.flatMap((d, i) => nudges.map(n => ({ i, n, axis: i >> 1, sign: i % 2 ? -1 : 1, skip: STEP })));
        const update = w => { w.t = free(taken[w.axis][w.n], w.sign); };
        ways.forEach(update);
        for (let tries = 0; tries < 150; tries++) {
          let w = null;
          for (const k of ways) if (k.t <= cap + 1e-4 && (!w || k.t < w.t - 0.002)) w = k;
          if (!w) return null;
          const s = w.t + STEP, v = [0,0,0];
          v[w.axis] = s * w.sign; v[(w.axis+1)%3] = ASIDE[w.n][0]; v[(w.axis+2)%3] = ASIDE[w.n][1];
          let x = null, by;
          for (const it of order) { for (const c of caseSolids) if ((x = common(it, c, v))) break; if (x) { by = it; break; } }
          if (!x) return { dir: w.i, dist: s };
          order.splice(order.indexOf(by), 1); order.unshift(by);
          const line = { it: by, pts: spots(trianglesOf(x), w.axis, 24) };
          x.delete();
          if (line.pts.length) { told[w.axis].push(line); learn(w.axis, line, nudges); }
          for (const k of ways) if (k.axis === w.axis) update(k);
          if (w.t < s) { taken[w.axis][w.n].push(w.sign > 0 ? [w.t - STEP, s + w.skip] : [-s - w.skip, STEP - w.t]); w.skip *= 2; update(w); }
        }
        return null;
      };
      for (const s of seeds) for (const axis of [0,1,2]) {
        const line = { it: s.it, pts: spots(s.t, axis, 24) };
        if (line.pts.length) { told[axis].push(line); learn(axis, line, [0]); }
      }
      const plain = search([0], REACH), cap = plain ? plain.dist - EASE : REACH;
      if (cap <= 0) return plain;
      // Parts resting on something: lift them off by a hair, so the face they rest on doesn't block sideways moves.
      const nudges = ASIDE.map((_, i) => i).slice(1);
      told.forEach((lines, axis) => lines.slice(0, 12).forEach(l => learn(axis, { it: l.it, pts: l.pts.length > 32 ? l.pts.filter((_, i) => i % Math.ceil(l.pts.length / 32) === 0) : l.pts }, nudges)));
      return search(nudges, cap) || plain;
    };

    // Is this overlap nowhere deeper than CONTACT? Every point of it must leave the part and the case within that
    // distance, in opposite directions. Looks at the overlap as a whole first and then piece by piece, so that a peg
    // in a hole of its own size, or a part held between two faces, counts as touching.
    const shallow = (x, it, c) => {
      let budget = 160;
      const wall = c.at(grow(x.boundingBox(), CONTACT));
      const cleared = (y, e) => {
        for (const [m, k] of [[it.m, CONTACT], [wall, -CONTACT]]) {
          budget--;
          const s = m.translate(e.map(v => v * k)), r = overlap(y, s), v = r.volume();
          r.delete(); s.delete();
          if (v > VOL) return false;
        }
        return true;
      };
      const test = (y, level) => {
        const V = y.volume();
        if (V <= VOL) return true;
        if (V > CONTACT * 1.5 * y.surfaceArea()) return false;              // too thick to be a thin layer
        const { p, idx } = trianglesOf(y), faces = [];
        for (let i = 0; i < idx.length; i += 3) {
          const [a, b, d] = [0,1,2].map(k => [p[idx[i+k]*3], p[idx[i+k]*3+1], p[idx[i+k]*3+2]]), u = plus(b, a, -1), w = plus(d, a, -1);
          const n = [u[1]*w[2]-u[2]*w[1], u[2]*w[0]-u[0]*w[2], u[0]*w[1]-u[1]*w[0]], area = Math.hypot(...n);
          if (area > 1e-10) faces.push({ area, n: unit(n), mid: [0,1,2].map(k => (a[k] + b[k] + d[k]) / 3) });
        }
        faces.sort((a, b) => b.area - a.area);
        const zone = grow(y.boundingBox(), CONTACT * 4);
        const seen = t => [0,1,2].map(a => ({ t, a, l: near(t, zone, a) })).sort((a, b) => a.l.length - b.l.length)[0];
        const outside = (k, q) => { const s = inside(k.t, k.l, k.a, q[(k.a+1)%3], q[(k.a+2)%3]); if (s) for (let i = 0; i < s.length; i += 2) if (q[k.a] > s[i] && q[k.a] < s[i+1]) return false; return true; };
        const A = seen(it.t), B = seen(c.t), passes = (p, e, l) => outside(A, plus(p, e, -l)) && outside(B, plus(p, e, l));  // a quick look; "cleared" decides
        const main = [];                       // up to three main face directions
        for (const f of faces) {
          const k = main.find(g => Math.abs(dot(g, f.n)) / Math.hypot(...g) > 0.9);
          if (k) { const s = Math.sign(dot(k, f.n)) * f.area; for (let i = 0; i < 3; i++) k[i] += f.n[i] * s; }
          else if (main.length < 3) main.push(f.n.map(v => v * f.area));
        }
        const dirs = [];
        const signs = main.length === 3 ? [-1,0,1] : [0];
        for (const i of [-1,0,1]) for (const j of main.length > 1 ? [-1,0,1] : [0]) for (const k of signs)
          if (i || j || k) dirs.push(unit([i, j, k].reduce((s, f, q) => f ? plus(s, unit(main[q]), f) : s, [0,0,0])));
        dirs.push(...DIRS);
        const pts = faces.slice(0, 40).map(f => f.mid);
        if (pts.some(q => !dirs.some(e => passes(q, e, CONTACT * 1.5)) && !ROUND.some(e => passes(q, e, CONTACT * 1.5)))) return false;
        let tried = 0;
        for (const e of dirs) if (tried < 3 && pts.every(q => passes(q, e, CONTACT + 1e-6))) { tried++; if (cleared(y, e)) return true; }
        if (level >= 7 || budget <= 0) return false;
        const b = y.boundingBox(), size = b.max.map((v, i) => v - b.min[i]), axis = size.indexOf(Math.max(...size)), n = [0,0,0];
        if (size[axis] < CONTACT) return false;
        n[axis] = 1; budget--;
        const halves = y.splitByPlane(n, (b.min[axis] + b.max[axis]) / 2);
        try { return halves.every(h => { if (h.status() !== 'NoError') throw new Error('The overlap test failed.'); return test(h, level + 1); }); }
        finally { halves.forEach(h => h.delete()); }
      };
      return test(x, 0);
    };

    // For a part that touches the case somewhere: the least room it has at its other faces, if below the clearance.
    const elsewhere = mine => {
      if (clearance <= CONTACT) return null;
      const all = (dir, t, use) => { const v = DIRS[dir].map(k => k * t); for (const it of mine) for (const c of caseSolids) if (!apart(shift(it.box, v), c.box)) use(it, c, v); };
      // Leave out what it rests on, one side at a time: the case beyond the part's outer face on that side. Then measure,
      // without moving the part, to what is left of the case. Moving it first would change the very gaps being measured.
      const whole = around(mine.map(it => it.box)), reach = grow(whole, clearance);
      for (const dir of [4,5,0,1,2,3]) {
        const axis = dir >> 1, sign = dir % 2 ? -1 : 1, n = [0,0,0];
        n[axis] = sign;
        const from = sign * (sign > 0 ? whole.min[axis] : whole.max[axis]) + CONTACT + 1e-4;
        let gap = clearance;
        for (const c of caseSolids) {
          if (gap <= CONTACT) break;
          if (apart(reach, c.box)) continue;
          const w = c.at(reach).trimByPlane(n, from);
          try { if (!w.isEmpty()) for (const it of mine) if (!apart(grow(it.box, clearance), c.box)) gap = Math.min(gap, it.m.minGap(w, clearance)); }
          finally { w.delete(); }
        }
        // Just past where two round faces touch, triangles can show a gap of up to twice their own error: that is still the touch.
        if (gap > CONTACT + 0.04) return gap < clearance - 1e-3 ? { gap } : null;
      }
      // Something is close on every side: how far can it go each way before it runs into the case? Found with real overlap tests.
      let best = null;
      const hit = (dir, t) => { let any = false; all(dir, t, (it, c, v) => { if (any) return; const x = common(it, c, v); if (x) { x.delete(); any = true; } }); return any; };
      for (let dir = 0; dir < 6; dir++) {
        if (hit(dir, CONTACT + STEP) || !hit(dir, clearance)) continue;     // a side it already touches says nothing about the room elsewhere
        let lo = CONTACT + STEP, hi = clearance;
        while (hi - lo > STEP) { const mid = (lo + hi) / 2; if (hit(dir, mid)) hi = mid; else lo = mid; }
        if (hi < clearance - 1e-3 && !(best?.gap <= hi)) best = { gap: hi };
      }
      return best;
    };

    const clashes = [], tight = [], touching = [], seeds = [];
    board.forEach((p, pi) => {
      const mine = items.filter(it => it.pi === pi), deep = [], touched = new Set();
      let gap = Infinity, gi = -1;
      for (const it of mine) for (const c of caseSolids) {
        const look = Math.max(clearance, CONTACT) + 0.01, reach = grow(it.box, look);   // never look less far than a touch reaches
        if (apart(reach, c.box)) continue;
        const x = common(it, c);
        if (!x) {
          const g = surfaceNear(c.t, reach) ? it.m.minGap(c.at(reach), look) : Infinity;
          if (g < gap) { gap = g; gi = c.ci; }
          if (g <= CONTACT) touched.add(c.ci);
          continue;
        }
        keep(x);
        const s = { it, c, x, t: trianglesOf(x) };
        seeds.push(s);
        if (shallow(x, it, c)) touched.add(c.ci); else deep.push(s);
      }
      if (deep.length) {
        const box = around(deep.map(s => s.x.boundingBox()));
        clashes.push({
          part: pi, name: p.name, exact: p.exact, hits: [...new Set(deep.map(s => s.c.ci))], volume: deep.reduce((v, s) => v + s.x.volume(), 0), box,
          move: clearing(mine, seeds.filter(s => s.it.pi === pi)),
          size: box.max.map((v, i) => v - box.min[i]),
          meshes: deep.map(s => { const g = s.x.getMesh(); return { positions: takeXYZ(g), indices: g.triVerts.slice() }; }),
        });
      } else if (touched.size) touching.push({ part: pi, name: p.name, exact: p.exact, hits: [...touched], elsewhere: elsewhere(mine) });
      else if (gap < clearance - 1e-3) tight.push({ part: pi, name: p.name, exact: p.exact, hits: [gi], gap });
    });
    clashes.sort((a, b) => (b.move?.dist ?? 99) - (a.move?.dist ?? 99));
    tight.sort((a, b) => a.gap - b.gap);
    const boardMove = !clashes.length ? null : items.length === 1 ? clashes[0].move : clearing(items, seeds);

    const unchecked = [];
    for (const [side, parts] of [['board', board], ['case', cas]]) parts.forEach((p, part) => { if (p.missing || !p.solids.length) unchecked.push({ side, part, name: p.name, missing: p.missing || 1 }); });
    let share = 0;                             // how much of the board's outer box lies in the case's outer box
    if (items.length && caseSolids.length) {
      const a = around(items.map(i => i.box)), b = around(caseSolids.map(c => c.box));
      share = [0,1,2].reduce((s, i) => s * Math.max(0, Math.min(1, (Math.min(a.max[i], b.max[i]) - Math.max(a.min[i], b.min[i])) / (a.max[i] - a.min[i]))), 1);
    }
    const met = clashes.length + tight.length + touching.length > 0;
    return { clashes, tight, touching, boardMove, inside: share > 0 || met, share, unchecked, boxes: items.length };
  } finally { trash.forEach(m => m.delete()); cas.forEach(c => c.solids.forEach(trim)); }
}

// ---------- plugs and cables ----------

const SPARE = 0.05;                            // a plug may eat this much into something before it counts, as the shapes are only that exact
// plugs: shapes from plugs.js, in the board's own axes. For each one: what is in the way of its body and of its cable,
// and between which distances from the front of the socket. The case, the board's other parts and the other plugs all count.
export function checkPlugs(M, board, cas, matrix, plugs) {
  if (!plugs?.length) return [];
  const trash = [], keep = m => (trash.push(m), m), boxed = m => { const b = m.boundingBox(); return { min: [...b.min], max: [...b.max] }; };
  try {
    const rod = (w, h, r, from, to) => {       // a bar with rounded edges, standing up along Z
      r = Math.max(0.01, Math.min(r, w / 2, h / 2));
      const c = keep(M.Manifold.cylinder(to - from, r, r, 48)), x = Math.max(0, w / 2 - r), y = Math.max(0, h / 2 - r);
      return keep(M.Manifold.hull([[x, y], [-x, y], [x, -y], [-x, -y]].map(([a, b]) => keep(c.translate([a, b, from])))));
    };
    const made = plugs.map(p => {
      const bars = [['body', rod(p.w - 2 * SPARE, p.h - 2 * SPARE, p.r - SPARE, p.from, p.body)]];
      if (p.cable && p.out > p.body) bars.push(['cable', rod(p.cable, p.cable, p.cable / 2, p.body, p.out)]);
      return bars.map(([piece, m]) => { const own = keep(m.transform(p.matrix)), there = keep(own.transform(matrix)); return { piece, own, there, box: boxed(own), at: boxed(there) }; });
    });
    const meet = (a, b) => { const x = a.intersect(b), s = x.status(); if (s !== 'NoError') { x.delete(); throw new Error('The plug test failed (' + s + ').'); } if (x.volume() > 1e-3) return keep(x); x.delete(); return null; };
    const caseSolids = cas.flatMap((c, i) => c.solids.map(m => ({ m, i, box: boxOf(trianglesOf(m)) })));
    const parts = board.flatMap((c, i) => c.solids.map(m => ({ m, i, box: boxOf(trianglesOf(m)) })));
    return plugs.map((p, k) => {
      const hits = [], world = times(matrix, p.matrix), away = (x, m) => {      // span of an overlap along the plug, from the front of the socket
        const { p: v } = trianglesOf(x); let from = Infinity, to = -Infinity;
        for (let i = 0; i < v.length; i += 3) { const d = (v[i] - m[12]) * m[8] + (v[i+1] - m[13]) * m[9] + (v[i+2] - m[14]) * m[10]; from = Math.min(from, d); to = Math.max(to, d); }
        return { from, to };
      };
      const add = (piece, what, i, x, m, place) => {
        const { from, to } = away(x, m), old = hits.find(h => h.piece === piece && h.what === what && h.index === i);
        const y = place ? keep(x.transform(place)) : x, g = y.getMesh(), mesh = { positions: takeXYZ(g), indices: g.triVerts.slice() }, box = boxed(y);
        if (old) { old.from = Math.min(old.from, from); old.to = Math.max(old.to, to); old.meshes.push(mesh); old.box = around([old.box, box]); }
        else hits.push({ piece, what, index: i, from, to, meshes: [mesh], box });
      };
      for (const bar of made[k]) {
        for (const c of caseSolids) { if (apart(bar.at, c.box)) continue; const x = meet(c.m, bar.there); if (x) add(bar.piece, 'case', c.i, x, world); }
        for (const c of parts) { if (c.i === p.part || apart(bar.box, c.box)) continue; const x = meet(c.m, bar.own); if (x) add(bar.piece, 'board', c.i, x, p.matrix, matrix); }
        made.forEach((o, j) => { if (j !== k) for (const b of o) { if (apart(bar.box, b.box)) continue; const x = meet(bar.own, b.own); if (x) add(bar.piece, 'plug', j, x, p.matrix, matrix); } });
      }
      return { part: p.part, hits: hits.sort((a, b) => (a.piece > b.piece) - (a.piece < b.piece) || a.from - b.from) };
    });
  } finally { trash.forEach(m => m.delete()); }
}
const times = (a, b) => { const r = Array(16).fill(0); for (let c = 0; c < 4; c++) for (let i = 0; i < 4; i++) for (let k = 0; k < 4; k++) r[4*c+i] += a[4*k+i] * b[4*c+k]; return r; };

function takeXYZ(g) {
  const n = g.numProp, src = g.vertProperties, out = new Float32Array(src.length / n * 3);
  for (let i = 0, j = 0; i < src.length; i += n) { out[j++] = src[i]; out[j++] = src[i+1]; out[j++] = src[i+2]; }
  return out;
}
