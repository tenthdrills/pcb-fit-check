// Guesses where a circuit board sits in its case, so the visitor doesn't have to drag it there.
//
//   lineUp(boardParts, caseParts) -> { matrix, confidence, how, alternatives }
//
// matrix        column-major 4x4 (as three.js) that moves the board into place; always rigid
// confidence    'high' only when the evidence is strong AND no other placement comes close, else 'low'
// how           one plain sentence for the visitor
// alternatives  up to 3 other placements in the same shape, best first
//
// No page code and no dependencies, so it can run in a worker. Lengths are millimetres.
//
// How it works: find the bare board and its flat direction; try each main direction of the case, either
// side up; get candidate positions from matching screw holes, or failing that from the walls; drop each
// one onto the flat faces below or above it; score what's left on overlap, contact, walls and openings.

const FLUSH = 0.03;            // faces closer than this count as touching
const HOLE_TOL = 0.35;         // how far a hole may be from its post
const MARGIN = 0.6;            // score lead over the next placement needed before saying 'high'

const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const cross = (a, b) => [a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0]];
const unit = a => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const push = (map, k, v) => { const l = map.get(k); l ? l.push(v) : map.set(k, [v]); };

// ---------- triangles and directions ----------

// One mesh as loose triangles with outward normals and areas.
function readMesh(mesh, name) {
  const { positions: p, indices: q } = mesh, n = q.length / 3 | 0;
  const tri = new Float64Array(n * 9), nrm = new Float64Array(n * 3), area = new Float64Array(n);
  let total = 0, volume = 0, k = 0;
  const ox = p[0] || 0, oy = p[1] || 0, oz = p[2] || 0;
  for (let i = 0; i < n; i++) {
    const a = q[3*i] * 3, b = q[3*i+1] * 3, c = q[3*i+2] * 3;
    const ax = p[a], ay = p[a+1], az = p[a+2], ux = p[b] - ax, uy = p[b+1] - ay, uz = p[b+2] - az;
    const vx = p[c] - ax, vy = p[c+1] - ay, vz = p[c+2] - az;
    const x = uy*vz - uz*vy, y = uz*vx - ux*vz, z = ux*vy - uy*vx, l = Math.hypot(x, y, z);
    if (!(l > 1e-9)) continue;
    tri.set([ax, ay, az, p[b], p[b+1], p[b+2], p[c], p[c+1], p[c+2]], k * 9);
    nrm[3*k] = x / l; nrm[3*k+1] = y / l; nrm[3*k+2] = z / l; area[k++] = l / 2;
    total += l / 2; volume += (ax - ox) * x + (ay - oy) * y + (az - oz) * z;
  }
  if (volume < 0) for (let i = 0; i < k * 3; i++) nrm[i] = -nrm[i];      // inside-out file
  return { name, n: k, tri: tri.subarray(0, k * 9), nrm: nrm.subarray(0, k * 3), area: area.subarray(0, k), total };
}

// Flat area facing each direction, opposite directions counted together. Biggest first.
function directions(geoms) {
  const bins = new Map();
  for (const g of geoms) for (let i = 0; i < g.n; i++) {
    let x = g.nrm[3*i], y = g.nrm[3*i+1], z = g.nrm[3*i+2];
    const f = Math.abs(z) > 0.01 ? z : Math.abs(y) > 0.01 ? y : x;
    if (f < 0) { x = -x; y = -y; z = -z; }
    const k = (Math.round(x * 50) + 60) * 40000 + (Math.round(y * 50) + 60) * 200 + Math.round(z * 50) + 60;
    let b = bins.get(k);
    if (!b) bins.set(k, b = { area: 0, top: 0, dir: null });
    b.area += g.area[i];
    if (g.area[i] > b.top) { b.top = g.area[i]; b.dir = [x, y, z]; }
  }
  return [...bins.values()].sort((a, b) => b.area - a.area);
}

// The exact direction near d: average of the faces that agree with the largest one.
function sharpen(geoms, d) {
  const sum = [0, 0, 0];
  for (const g of geoms) for (let i = 0; i < g.n; i++) {
    const c = g.nrm[3*i] * d[0] + g.nrm[3*i+1] * d[1] + g.nrm[3*i+2] * d[2];
    if (Math.abs(c) < 0.9999995) continue;
    const w = Math.sign(c) * g.area[i];
    for (let j = 0; j < 3; j++) sum[j] += w * g.nrm[3*i+j];
  }
  const s = unit(sum);
  return s.map(v => Math.abs(v) < 1e-5 ? 0 : v).map((v, _, all) => v / Math.hypot(...all));
}

// Likely "up" directions of the case: the ones most faces are either square to or run along.
function caseAxes(geoms) {
  const bins = directions(geoms), out = [];
  const ranked = bins.slice(0, 60).map(b => {
    let s = 0;
    for (const o of bins) { const c = Math.abs(dot(b.dir, o.dir)); if (c > 0.9998 || c < 0.03) s += o.area; }
    return { dir: b.dir, s };
  }).sort((a, b) => b.s - a.s);
  for (const r of ranked) {
    if (out.length >= 5) break;
    const { dir } = bins.find(b => Math.abs(dot(b.dir, r.dir)) > 0.9994);          // the main face here, not the edge of a fillet
    if (out.every(o => Math.abs(dot(o, dir)) < 0.999)) out.push(dir);
  }
  return out.map(d => sharpen(geoms, d));
}

function frameFor(axis) {
  const h = [0, 1, 2].map(i => +(i === [0, 1, 2].reduce((m, j) => Math.abs(axis[j]) < Math.abs(axis[m]) - 1e-6 ? j : m, 0)));
  const v = unit(cross(axis, h)), u = cross(v, axis);
  return [u, v, axis];
}
// Triangles seen along the frame's third direction.
function project(g, F, o = [0, 0, 0]) {
  const tri = new Float64Array(g.n * 9), nrm = new Float64Array(g.n * 3), [u, v, w] = F;
  for (let i = 0; i < tri.length; i += 3) {
    const x = g.tri[i] - o[0], y = g.tri[i+1] - o[1], z = g.tri[i+2] - o[2];
    tri[i] = x*u[0] + y*u[1] + z*u[2]; tri[i+1] = x*v[0] + y*v[1] + z*v[2]; tri[i+2] = x*w[0] + y*w[1] + z*w[2];
  }
  for (let i = 0; i < nrm.length; i += 3) {
    const x = g.nrm[i], y = g.nrm[i+1], z = g.nrm[i+2];
    nrm[i] = x*u[0] + y*u[1] + z*u[2]; nrm[i+1] = x*v[0] + y*v[1] + z*v[2]; nrm[i+2] = x*w[0] + y*w[1] + z*w[2];
  }
  return { name: g.name, n: g.n, tri, nrm, area: g.area };
}

// ---------- walls and round features, seen from above ----------

// Upright faces as line pieces with a height range. Material is on the left of a -> b.
function wallsOf(views) {
  const cells = new Map(), px = [], py = [], C = 0.004;
  const pointId = (x, y) => {
    const i = Math.floor(x / C), j = Math.floor(y / C);
    for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++)
      for (const id of cells.get(a * 67108864 + b) || []) if (Math.abs(px[id] - x) < 1e-3 && Math.abs(py[id] - y) < 1e-3) return id;
    px.push(x); py.push(y); push(cells, i * 67108864 + j, px.length - 1);
    return px.length - 1;
  };
  const found = new Map();
  for (const g of views) for (let i = 0; i < g.n; i++) {
    if (Math.abs(g.nrm[3*i+2]) > 0.06) continue;                // allows about 3 degrees of draft
    const t = g.tri, o = i * 9, l = Math.hypot(g.nrm[3*i], g.nrm[3*i+1]);
    const nx = g.nrm[3*i] / l, ny = g.nrm[3*i+1] / l, along = k => -ny * t[o+3*k] + nx * t[o+3*k+1];
    let a = 0, b = 1, level = false;
    for (const [p, q] of [[0, 1], [1, 2], [2, 0]])              // a level edge if there is one, else the full width
      if (Math.abs(t[o+3*p+2] - t[o+3*q+2]) < 1e-4) { a = p; b = q; level = true; break; }
    if (!level) for (let k = 0; k < 3; k++) { if (along(k) < along(a)) a = k; if (along(k) > along(b)) b = k; }
    if (along(a) > along(b)) [a, b] = [b, a];
    if (along(b) - along(a) < 2e-3) continue;
    const ia = pointId(t[o+3*a], t[o+3*a+1]), ib = pointId(t[o+3*b], t[o+3*b+1]);
    if (ia === ib) continue;
    push(found, ia * 67108864 + ib, { ia, ib, nx, ny, z0: Math.min(t[o+2], t[o+5], t[o+8]), z1: Math.max(t[o+2], t[o+5], t[o+8]) });
  }
  const segs = [];
  for (const list of found.values()) {
    list.sort((p, q) => p.z0 - q.z0);
    let cur = null;
    for (const s of list) {
      if (cur && s.z0 <= cur.z1 + 1e-3) cur.z1 = Math.max(cur.z1, s.z1);
      else segs.push(cur = { ...s, ax: px[s.ia], ay: py[s.ia], bx: px[s.ib], by: py[s.ib], arc: false });
    }
  }
  for (const s of segs) s.len = Math.hypot(s.bx - s.ax, s.by - s.ay);
  return segs;
}

// Round walls. Each corner of a polygonised circle votes for the circle through it and its neighbours.
function roundsOf(segs) {
  const from = new Map(), cells = new Map(), groups = [];
  for (const s of segs) push(from, s.ia, s);
  for (const s of segs) for (const q of from.get(s.ib) || []) {
    if (q.z0 >= s.z1 || s.z0 >= q.z1) continue;
    const ux = s.bx - s.ax, uy = s.by - s.ay, vx = q.bx - q.ax, vy = q.by - q.ay;
    const turn = Math.atan2(ux*vy - uy*vx, ux*vx + uy*vy);
    if (Math.abs(turn) < 0.015 || Math.abs(turn) > 1.09) continue;          // up to a hexagon
    const wx = q.bx - s.ax, wy = q.by - s.ay, d = 2 * (ux*wy - uy*wx), uu = ux*ux + uy*uy, ww = wx*wx + wy*wy;
    const x = s.ax + (wy*uu - uy*ww) / d, y = s.ay + (ux*ww - wx*uu) / d, r = Math.hypot(x - s.ax, y - s.ay);
    if (!(r > 0.2 && r < 500)) continue;
    const tol = 0.03 + 0.004 * r, hole = turn < 0, i = Math.floor(x / 2), j = Math.floor(y / 2);
    let hit = null;
    for (let a = i - 1; a <= i + 1 && !hit; a++) for (let b = j - 1; b <= j + 1 && !hit; b++)
      for (const g of cells.get(a * 67108864 + b) || [])
        if (g.hole === hole && Math.abs(g.r - r) < tol && Math.abs(g.x - x) < tol && Math.abs(g.y - y) < tol) { hit = g; break; }
    if (!hit) { hit = { x, y, r, hole, segs: new Set() }; groups.push(hit); push(cells, i * 67108864 + j, hit); }
    hit.segs.add(s); hit.segs.add(q);
  }
  const out = [];
  for (const g of groups) {
    if (g.segs.size < 4) continue;
    const list = [...g.segs].sort((a, b) => a.z0 - b.z0);
    let run = [], top = -Infinity;
    const flush = () => {
      if (run.length < 4) return;
      const c = fitCircle(run) || g, seen = new Uint8Array(72);
      for (const s of run) {
        const a = Math.atan2(s.ay - c.y, s.ax - c.x);
        let d = Math.atan2(s.by - c.y, s.bx - c.x) - a;
        d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
        const lo = Math.min(a, a + d), hi = Math.max(a, a + d);
        for (let k = Math.ceil(lo / (Math.PI / 36) - 0.5); (k + 0.5) * Math.PI / 36 <= hi; k++) seen[((k % 72) + 72) % 72] = 1;
      }
      const cover = seen.reduce((a, b) => a + b, 0) / 72;
      if (cover > 0.2) run.forEach(s => s.arc = true);
      out.push({ x: c.x, y: c.y, r: c.r, hole: g.hole, cover, z0: Math.min(...run.map(s => s.z0)), z1: Math.max(...run.map(s => s.z1)) });
    };
    for (const s of list) {
      if (s.z0 > top + 1e-3) { flush(); run = []; }
      run.push(s); top = Math.max(run.length > 1 ? top : -Infinity, s.z1);
    }
    flush();
  }
  return out;
}

function fitCircle(segs) {
  let n = 0, mx = 0, my = 0;
  for (const s of segs) { n += 2; mx += s.ax + s.bx; my += s.ay + s.by; }
  mx /= n; my /= n;
  let xx = 0, xy = 0, yy = 0, xz = 0, yz = 0, zz = 0;
  const pts = segs.flatMap(s => [[s.ax - mx, s.ay - my], [s.bx - mx, s.by - my]]);
  for (const [x, y] of pts) { const z = x*x + y*y; xx += x*x; xy += x*y; yy += y*y; xz += x*z; yz += y*z; zz += z; }
  const d = 2 * (xx*yy - xy*xy);
  if (Math.abs(d) < 1e-9) return null;
  const x = (yy*xz - xy*yz) / d, y = (xx*yz - xy*xz) / d, r = Math.sqrt(zz / n + x*x + y*y);
  if (pts.some(p => Math.abs(Math.hypot(p[0] - x, p[1] - y) - r) > 0.02 + 0.005 * r)) return null;
  return { x: x + mx, y: y + my, r };
}

// Straight-wall angles, folded to a quarter turn, strongest first.
function wallAngles(list, max = 3) {
  const Q = Math.PI / 2, bins = new Map();
  for (const { a, w } of list) {
    const f = ((a % Q) + Q) % Q, k = Math.round(f / 0.005) % 314;
    const b = bins.get(k) || { w: 0, top: 0, a: 0 };
    b.w += w; if (w > b.top) { b.top = w; b.a = f; }
    bins.set(k, b);
  }
  const out = [], sorted = [...bins.values()].sort((p, q) => q.w - p.w);
  for (const b of sorted) {
    if (out.length >= max || b.w < sorted[0].w * 0.08) break;
    if (out.some(o => { const d = Math.abs(o - b.a); return Math.min(d, Q - d) < 0.02; })) continue;
    let s = 0, sw = 0;                                           // average the faces that agree
    for (const { a, w } of list) { let d = a - b.a; d -= Q * Math.round(d / Q); if (Math.abs(d) < 2e-3) { s += d * w; sw += w; } }
    out.push(b.a + s / sw);
  }
  return out;
}

// ---------- solid heights on a grid ----------

// For each grid square, the height ranges that are solid. Exact in height, sampled across.
function columnsOf(views, step) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const g of views) for (let i = 0; i < g.tri.length; i += 3) {
    const x = g.tri[i], y = g.tri[i+1];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  x0 -= step * 0.6137; y0 -= step * 0.5791;
  const nx = Math.ceil((x1 - x0) / step) + 1, ny = Math.ceil((y1 - y0) / step) + 1;
  let cap = 1 << 16, cell = new Int32Array(cap), z = new Float64Array(cap), sg = new Int8Array(cap), n = 0;
  const count = new Int32Array(nx * ny + 1);
  for (const g of views) for (let i = 0; i < g.n; i++) {
    const wz = g.nrm[3*i+2];
    if (Math.abs(wz) < 1e-6) continue;
    const t = g.tri, o = i * 9, sx = -g.nrm[3*i] / wz, sy = -g.nrm[3*i+1] / wz;
    const lo = Math.min(t[o+1], t[o+4], t[o+7]), hi = Math.max(t[o+1], t[o+4], t[o+7]);
    for (let j = Math.max(0, Math.ceil((lo - y0) / step - 0.5)); j < ny; j++) {
      const y = y0 + (j + 0.5) * step;
      if (y >= hi) break;
      let a = Infinity, b = -Infinity;
      for (let k = 0; k < 3; k++) {
        let p = o + 3*k, q = o + 3*((k + 1) % 3);
        if (t[p+1] > t[q+1] || (t[p+1] === t[q+1] && t[p] > t[q])) { const s = p; p = q; q = s; }   // same sum for both neighbours
        if (!(t[p+1] <= y && y < t[q+1])) continue;
        const x = t[p] + (t[q] - t[p]) * ((y - t[p+1]) / (t[q+1] - t[p+1]));
        if (x < a) a = x; if (x > b) b = x;
      }
      for (let c = Math.max(0, Math.ceil((a - x0) / step - 0.5)); c < nx; c++) {
        const x = x0 + (c + 0.5) * step;
        if (x >= b) break;
        if (n === cap) {
          cap *= 2;
          const c2 = new Int32Array(cap), z2 = new Float64Array(cap), s2 = new Int8Array(cap);
          c2.set(cell); z2.set(z); s2.set(sg); cell = c2; z = z2; sg = s2;
        }
        cell[n] = j * nx + c; z[n] = t[o+2] + sx * (x - t[o]) + sy * (y - t[o+1]); sg[n++] = wz > 0 ? -1 : 1;
        count[j * nx + c]++;
      }
    }
  }
  const start = new Int32Array(nx * ny + 1), at = new Int32Array(nx * ny), order = new Int32Array(n);
  for (let c = 0, s = 0; c < nx * ny; c++) { at[c] = s; s += count[c]; }
  for (let i = 0; i < n; i++) order[at[cell[i]]++] = i;
  const spans = new Float64Array(n + 2);
  let m = 0;
  for (let c = 0; c < nx * ny; c++) {
    start[c] = m;
    if (!count[c]) continue;
    const l = [];
    for (let i = at[c] - count[c]; i < at[c]; i++) l.push(order[i]);
    l.sort((p, q) => Math.abs(z[p] - z[q]) < 1e-5 ? sg[q] - sg[p] : z[p] - z[q]);
    if (l.reduce((s, i) => s + sg[i], 0) === 0) {
      for (let k = 0, w = 0; k < l.length; k++) {
        const before = w; w += sg[l[k]];
        if (before <= 0 && w > 0) spans[m++] = z[l[k]];
        else if (before > 0 && w <= 0) spans[m++] = z[l[k]];
      }
      if (m & 1) m--;
    } else for (let k = 0; k + 1 < l.length; k += 2) { spans[m++] = z[l[k]]; spans[m++] = z[l[k+1]]; }   // leaky mesh: pair them up
  }
  start[nx * ny] = m;
  return { x0, y0, nx, ny, step, start, spans };
}
const cellAt = (G, x, y) => {
  const i = Math.floor((x - G.x0) / G.step), j = Math.floor((y - G.y0) / G.step);
  return i < 0 || j < 0 || i >= G.nx || j >= G.ny ? -1 : j * G.nx + i;
};
const solidAt = (G, c, z) => {
  for (let i = G.start[c]; i < G.start[c+1]; i += 2) if (G.spans[i] < z && z < G.spans[i+1]) return true;
  return false;
};
// Walks level through the case. Returns the distance to the first solid, or Infinity if the way out is open.
function rayOut(G, x, y, z, dx, dy) {
  for (let d = 0; ; d += G.step * 0.9) {
    const c = cellAt(G, x + dx * d, y + dy * d);
    if (c < 0) return Infinity;
    if (solidAt(G, c, z)) return d;
  }
}

// ---------- the board ----------

const BOARD_NAME = /pcb|board/i;

// The bare board: the largest flat part, or the largest pair of facing flat sides in a one-piece file.
function findSlab(geoms) {
  let best = null;
  for (const g of [...geoms].sort((a, b) => b.total - a.total).slice(0, 12)) {
    for (const b of directions([g]).slice(0, 3)) {
      const n = sharpen([g], b.dir), up = new Map(), down = new Map();
      for (let i = 0; i < g.n; i++) {
        const c = g.nrm[3*i]*n[0] + g.nrm[3*i+1]*n[1] + g.nrm[3*i+2]*n[2];
        if (Math.abs(c) < 0.99999) continue;
        const d = g.tri[9*i]*n[0] + g.tri[9*i+1]*n[1] + g.tri[9*i+2]*n[2], k = Math.round(d * 200), m = c > 0 ? up : down;
        const e = m.get(k) || { a: 0, d: 0 };
        e.a += g.area[i]; e.d += d * g.area[i]; m.set(k, e);
      }
      const tops = m => [...m.values()].sort((p, q) => q.a - p.a).slice(0, 8).map(e => ({ a: e.a, d: e.d / e.a }));
      for (const t of tops(up)) for (const u of tops(down)) {
        const thick = t.d - u.d, a = Math.min(t.a, u.a);
        if (thick < 0.15 || thick > 3.6 || Math.sqrt(a) < 3 * thick) continue;
        const score = a * (BOARD_NAME.test(g.name) ? 2 : 1);
        if (!best || score > best.score) best = { score, g, n, bottom: u.d, t: thick };
      }
    }
  }
  return best;
}

// Exact size of a list of points. With near, only points close to that box and clear of the board itself.
function extent(p, near, step, t) {
  const e = { x0: Infinity, y0: Infinity, z0: Infinity, x1: -Infinity, y1: -Infinity, z1: -Infinity };
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i+1], z = p[i+2];
    if (near && ((z > -0.02 && z < t + 0.02) || x < near.x0 - step || x > near.x1 + step || y < near.y0 - step || y > near.y1 + step)) continue;
    if (x < e.x0) e.x0 = x; if (x > e.x1) e.x1 = x; if (y < e.y0) e.y0 = y; if (y > e.y1) e.y1 = y; if (z < e.z0) e.z0 = z; if (z > e.z1) e.z1 = z;
  }
  if (!near) return e;
  return e.x1 > e.x0 ? { ...e, z0: near.z0, z1: near.z1 } : near;
}

function readBoard(geoms) {
  const slab = findSlab(geoms);
  if (!slab) return null;
  const { g, n, bottom, t } = slab, origin = n.map(v => v * bottom);
  // Point the frame's x along the board's straight edges (or its parts' edges, if the board is round).
  let F = frameFor(n), view = project(g, F, origin);
  const inSlab = s => s.z0 < 0.3 * t && s.z1 > 0.7 * t;
  let segs = wallsOf([view]).filter(inSlab), rounds = roundsOf(segs);
  let angles = wallAngles(segs.filter(s => !s.arc).map(s => ({ a: Math.atan2(s.ny, s.nx), w: s.len })));
  const sides = [];
  for (const o of geoms) if (o !== g || !angles.length) {
    const v = project(o, F, origin);
    for (let i = 0; i < v.n; i++) if (Math.abs(v.nrm[3*i+2]) < 0.01 && v.area[i] > 0.2) sides.push({ a: Math.atan2(v.nrm[3*i+1], v.nrm[3*i]), w: v.area[i] });
  }
  const partAngles = sides.length ? wallAngles(sides) : [];
  const outer = rounds.filter(r => !r.hole && r.cover > 0.6 && r.r > 3).sort((a, b) => b.r - a.r)[0] || null;
  const a0 = (outer ? partAngles[0] ?? angles[0] : angles[0] ?? partAngles[0]) ?? 0;
  const turn = a => { const c = Math.cos(a), s = Math.sin(a); return (x, y) => [c*x + s*y, -s*x + c*y]; };
  const R = turn(a0);
  F = [[0, 1, 2].map(i => Math.cos(a0) * F[0][i] + Math.sin(a0) * F[1][i]), [0, 1, 2].map(i => -Math.sin(a0) * F[0][i] + Math.cos(a0) * F[1][i]), n];
  for (const s of segs) { [s.ax, s.ay] = R(s.ax, s.ay); [s.bx, s.by] = R(s.bx, s.by); [s.nx, s.ny] = R(s.nx, s.ny); }
  for (const r of rounds) [r.x, r.y] = R(r.x, r.y);
  angles = [...new Set([...angles, ...partAngles].map(a => a - a0))].filter((a, i, l) => l.findIndex(b => Math.abs(Math.sin(2 * (a - b))) < 0.03) === i).slice(0, 4);
  if (!angles.length) angles = [0];

  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const s of segs) { box.x0 = Math.min(box.x0, s.ax, s.bx); box.x1 = Math.max(box.x1, s.ax, s.bx); box.y0 = Math.min(box.y0, s.ay, s.by); box.y1 = Math.max(box.y1, s.ay, s.by); }
  if (!(box.x1 > box.x0)) return null;

  const step = clamp(Math.sqrt((box.x1 - box.x0) * (box.y1 - box.y0) / 4000), 0.2, 1.5);
  const bare = project(g, F, origin), G = columnsOf([bare], step);
  const flat = [], parts = [], at = c => [G.x0 + (c % G.nx + 0.5) * step, G.y0 + (Math.floor(c / G.nx) + 0.5) * step];
  const isFlat = new Uint8Array(G.nx * G.ny), extra = new Map();
  for (let c = 0; c < G.nx * G.ny; c++) {
    if (G.start[c] === G.start[c+1]) continue;
    const [x, y] = at(c);
    if (solidAt(G, c, t / 2)) { isFlat[c] = 1; flat.push(x, y); }
    const lo = G.spans[G.start[c]], hi = G.spans[G.start[c+1] - 1], mine = isFlat[c];
    if (hi > t + 0.05) extra.set(c, [mine ? t : Math.max(lo, 0), hi]);        // parts modelled in one piece with the board
    else if (lo < -0.05) extra.set(c, [lo, mine ? 0 : hi]);
  }
  // Split those one-piece parts into neighbours, then add every separate part. Hollow shells count as filled.
  const blobs = [];
  while (extra.size) {
    const [first] = extra.keys(), blob = [], todo = [first];
    while (todo.length) {
      const c = todo.pop(), e = extra.get(c);
      if (!e) continue;
      extra.delete(c); blob.push([...at(c), ...e]);
      todo.push(c - 1, c + 1, c - G.nx, c + G.nx);
    }
    blob.box = extent(bare.tri, extent(blob.flatMap(b => [b[0], b[1], b[2], b[0], b[1], b[3]])), step, t);
    blobs.push(blob);
  }
  for (const o of geoms) {
    if (o === g) continue;
    const v = project(o, F, origin), H = columnsOf([v], step), blob = [];
    for (let c = 0; c < H.nx * H.ny; c++) if (H.start[c] < H.start[c+1])
      blob.push([H.x0 + (c % H.nx + 0.5) * step, H.y0 + (Math.floor(c / H.nx) + 0.5) * step, H.spans[H.start[c]], H.spans[H.start[c+1] - 1]]);
    blob.box = extent(v.tri);
    if (blob.length) blobs.push(blob);
  }
  const total = blobs.reduce((s, b) => s + b.length, 0), skip = Math.max(1, Math.ceil(total / 6000));
  let k = 0;
  for (const b of blobs) for (const c of b) if (k++ % skip === 0) parts.push(...c);

  // Parts at the board edge are probably connectors, which should face an opening.
  const plugs = [], sides4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (const b of blobs) {
    const e = b.box;
    if (e.z1 - e.z0 < 1 || (e.x1 - e.x0) * (e.y1 - e.y0) > 0.5 * (box.x1 - box.x0) * (box.y1 - box.y0)) continue;
    for (const [dx, dy] of sides4) {
      const wide = dx ? e.y1 - e.y0 : e.x1 - e.x0, face = dx ? (dx > 0 ? e.x1 : -e.x0) : (dy > 0 ? e.y1 : -e.y0);
      if (wide < 2) continue;
      let edge = -Infinity;
      for (let i = 0; i < flat.length; i += 2) {
        const across = dx ? flat[i+1] : flat[i];
        if (across > (dx ? e.y0 : e.x0) && across < (dx ? e.y1 : e.x1)) edge = Math.max(edge, flat[i] * dx + flat[i+1] * dy);
      }
      const out = face - edge;
      if (out < -1.2 || !(edge > -Infinity)) continue;
      plugs.push({ dx, dy, e, face, deep: Math.min(3, (dx ? e.x1 - e.x0 : e.y1 - e.y0) / 2), w: out > 0.4 ? 1 : out > -0.4 ? 0.6 : 0.25 });
    }
  }

  // Mounting holes: round, right through the board, not pin or via sized.
  let holes = rounds.filter(r => r.hole && r.cover > 0.8 && r.r >= 0.7 && r.r <= 5).map(r => ({ x: r.x, y: r.y, r: r.r }));
  const alike = h => holes.filter(o => Math.abs(o.r - h.r) < 0.06).length;
  holes.forEach(h => h.mates = alike(h));
  holes = holes.filter(h => h.mates <= 12).sort((a, b) => (b.r >= 1) - (a.r >= 1) || b.r - a.r).slice(0, 14);

  const rim = [], edge = segs.reduce((s, q) => s + q.len, 0) / 60;
  let run = edge / 2;
  for (const s of segs) for (run += s.len; run > edge; run -= edge) {
    const f = clamp((run - edge) / s.len, 0, 1);
    const p = [s.bx + (s.ax - s.bx) * f, s.by + (s.ay - s.by) * f, s.nx, s.ny];
    if (cellAt(G, p[0] + p[2] * 1.5, p[1] + p[3] * 1.5) < 0 || !isFlat[cellAt(G, p[0] + p[2] * 1.5, p[1] + p[3] * 1.5)]) rim.push(p);
  }
  let busy = 0;                                                   // more parts on the frame's upper side, or lower?
  for (let i = 0; i < parts.length; i += 4) busy += Math.max(0, parts[i+3] - t) - Math.max(0, -parts[i+2]);
  return { g, F, origin, t, busy, box, segs, holes, outer, angles, flat: Float64Array.from(flat), parts: Float64Array.from(parts), plugs, rim };
}

// ---------- the case, seen along one direction ----------

function readCase(geoms, axis, bounds) {
  const F = frameFor(axis), views = geoms.map(g => project(g, F));
  const segs = wallsOf(views), rounds = roundsOf(segs);
  const spots = [];                                               // round things that share a centre
  for (const r of rounds) {
    if (r.r > 9 || r.cover < 0.3) continue;
    let s = spots.find(p => Math.hypot(p.x - r.x, p.y - r.y) < 0.06);
    if (!s) spots.push(s = { x: r.x, y: r.y, list: [], best: 0 });
    s.list.push(r);
    if (r.cover > s.best) { s.best = r.cover; s.x = r.x; s.y = r.y; }
  }
  const angles = wallAngles(segs.filter(s => !s.arc).map(s => ({ a: Math.atan2(s.ny, s.nx), w: s.len * (s.z1 - s.z0) })));
  const grid = columnsOf(views, clamp(bounds / 400, 0.2, 1));
  return {
    F, segs, spots, grid, middle: [grid.x0 + grid.nx * grid.step / 2, grid.y0 + grid.ny * grid.step / 2], angles: angles.length ? angles : [0],
    bores: rounds.filter(r => r.hole && r.cover > 0.4 && r.r > 3),
  };
}

// ---------- candidate positions ----------

const place = (p, x, y) => [p.c * x - p.s * p.up * y + p.x, p.s * x + p.c * p.up * y + p.y];

// What a board hole could sit on: a peg through it, a screw hole behind it, or just a post.
function fits(hole, spot) {
  let kind = null;
  for (const r of spot.list) {
    if (r.hole ? r.r <= hole.r + 0.7 && r.cover > 0.5 : r.r <= hole.r + 0.1 && r.cover > 0.5) kind = r.hole ? kind || 'screw hole' : 'peg';
    else if (!r.hole && r.r <= hole.r + 4) kind ||= 'post';
  }
  return kind;
}

function matchHoles(board, cas) {
  const H = board.holes, out = [], seen = new Set();
  const spots = cas.spots.filter(s => H.some(h => fits(h, s))).slice(0, 400);
  if (H.length < 2 || spots.length < 2) return out;
  const pairs = [];
  for (let i = 0; i < spots.length; i++) for (let j = 0; j < spots.length; j++)
    if (i !== j) pairs.push([Math.hypot(spots[i].x - spots[j].x, spots[i].y - spots[j].y), i, j]);
  pairs.sort((a, b) => a[0] - b[0]);
  const cells = new Map();
  spots.forEach((s, i) => { s.id = i; s.post = s.list.some(r => !r.hole); });
  spots.forEach(s => push(cells, Math.floor(s.x) * 67108864 + Math.floor(s.y), s));
  const near = (x, y, h) => {
    let best = null, bd = HOLE_TOL;
    for (let a = Math.floor(x) - 1; a <= Math.floor(x) + 1; a++) for (let b = Math.floor(y) - 1; b <= Math.floor(y) + 1; b++)
      for (const s of cells.get(a * 67108864 + b) || []) { const d = Math.hypot(s.x - x, s.y - y); if (d < bd && fits(h, s)) { bd = d; best = s; } }
    return best;
  };
  let budget = 150000;
  for (let i = 0; i < H.length; i++) for (let j = i + 1; j < H.length; j++) {
    const d = Math.hypot(H[i].x - H[j].x, H[i].y - H[j].y);
    if (d < 4) continue;
    let lo = 0, hi = pairs.length;
    while (lo < hi) { const m = (lo + hi) >> 1; pairs[m][0] < d - HOLE_TOL ? lo = m + 1 : hi = m; }
    for (; lo < pairs.length && pairs[lo][0] < d + HOLE_TOL && budget-- > 0; lo++) {
      const P = spots[pairs[lo][1]], Q = spots[pairs[lo][2]];
      if (!fits(H[i], P) || !fits(H[j], Q)) continue;
      for (const up of [1, -1]) {
        const a = Math.atan2(Q.y - P.y, Q.x - P.x) - Math.atan2(up * (H[j].y - H[i].y), H[j].x - H[i].x);
        const p = { up, c: Math.cos(a), s: Math.sin(a), x: 0, y: 0 };
        const m = place(p, (H[i].x + H[j].x) / 2, (H[i].y + H[j].y) / 2);
        p.x = (P.x + Q.x) / 2 - m[0]; p.y = (P.y + Q.y) / 2 - m[1];
        const hits = H.map(h => near(...place(p, h.x, h.y), h));
        const key = up + ':' + hits.map(s => s ? s.id : '').join();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(settle(p, H.flatMap((h, k) => hits[k] ? [{ h, s: hits[k] }] : [])));
      }
    }
  }
  // Vent grids give hundreds of matches. Most holes first, then real posts, then the closest fit.
  const worth = p => p.match.length * 10 + p.match.filter(q => q.s.post).length - misfit(p);
  return out.map(p => [worth(p), p]).sort((a, b) => b[0] - a[0]).slice(0, 80).map(e => e[1]);
}
// Least-squares fit of the matched holes onto their posts.
function settle(p, match) {
  let hx = 0, hy = 0, sx = 0, sy = 0;
  for (const { h, s } of match) { hx += h.x; hy += p.up * h.y; sx += s.x; sy += s.y; }
  const n = match.length; hx /= n; hy /= n; sx /= n; sy /= n;
  let a = 0, b = 0;
  for (const { h, s } of match) {
    const x = h.x - hx, y = p.up * h.y - hy, u = s.x - sx, v = s.y - sy;
    a += x*u + y*v; b += x*v - y*u;
  }
  const l = Math.hypot(a, b) || 1, c = a / l, s = b / l;
  return { up: p.up, c, s, x: sx - c*hx + s*hy, y: sy - s*hx - c*hy, match };
}

// Every turn that makes the board's straight edges run along the case's walls.
function turns(board, cas) {
  const out = [];
  for (const up of [1, -1]) for (const b of board.angles) for (const c of cas.angles) for (let k = 0; k < 4; k++) {
    const a = c - up * b + k * Math.PI / 2;
    if (!out.some(o => o.up === up && Math.cos(o.a - a) > 0.9998)) out.push({ up, a });
  }
  return out;
}

// Centres the board between facing walls that are far enough apart to take it, or its connectors in their openings.
function matchWalls(board, cas) {
  const out = [], { box } = board, cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2;
  const cache = new Map();
  const facing = a => {                                           // flat walls square to direction a, grouped by position
    const k = Math.round(((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) * 1e4) % 62832;
    if (cache.has(k)) return cache.get(k);
    const dx = Math.cos(a), dy = Math.sin(a), m = new Map();
    for (const s of cas.segs) {
      if (s.nx * dx + s.ny * dy > -0.9998) continue;             // faces back towards the board
      const at = s.ax * dx + s.ay * dy, q = Math.round(at * 20), e = m.get(q) || { at, w: 0 };
      e.w += s.len * Math.min(20, s.z1 - s.z0); m.set(q, e);
    }
    const l = [...m.values()].sort((p, q) => q.w - p.w).slice(0, 14);
    cache.set(k, l); return l;
  };
  const middles = (a, size, most = Math.max(6, size * 0.5)) => {
    const l = [];
    for (const p of facing(a)) for (const q of facing(a + Math.PI)) {
      const room = p.at + q.at - size;
      if (room > -0.3 && room < most) l.push({ at: (p.at - q.at) / 2, room, w: Math.min(p.w, q.w) / (1 + Math.max(0, room)) });
    }
    return l.sort((p, q) => q.w - p.w).filter((e, i, all) => all.findIndex(o => Math.abs(o.at - e.at) < 0.02) === i).slice(0, 5);
  };
  for (const { up, a } of turns(board, cas)) {
    const c = Math.cos(a), s = Math.sin(a), spots = [];
    const xs = middles(a, box.x1 - box.x0), ys = middles(a + Math.PI / 2, box.y1 - box.y0);
    for (const q of board.plugs) if (q.w >= 0.6) {               // sideways, a connector lines up with its opening
      const { e } = q, wide = q.dx ? e.y1 - e.y0 : e.x1 - e.x0, off = q.dx ? up * ((e.y0 + e.y1) / 2 - cy) : (e.x0 + e.x1) / 2 - cx;
      const list = q.dx ? ys : xs, gaps = middles(q.dx ? a + Math.PI / 2 : a, wide, 3).sort((m, n) => Math.abs(m.room - 0.5) - Math.abs(n.room - 0.5));
      for (const g of gaps.slice(0, 2)) if (list.length < 8 && !list.some(o => Math.abs(o.at - (g.at - off)) < 0.02)) list.push({ at: g.at - off });
    }
    for (const p of xs) for (const q of ys) spots.push([c * p.at - s * q.at, s * p.at + c * q.at, 'walls']);
    if (!spots.length) spots.push([cas.middle[0], cas.middle[1], 'middle']);
    const reach = board.outer ? board.outer.r : Math.hypot(box.x1 - box.x0, box.y1 - box.y0) / 2;
    for (const b of cas.bores) if (b.r > reach - 0.1 && b.r < reach * 1.5 + 2) spots.push([b.x, b.y, 'round wall']);
    if (board.holes.length === 1) for (const f of cas.spots) if (fits(board.holes[0], f)) spots.push([f.x, f.y, 'hole']);
    for (const [x, y, by] of spots) {
      const p = { up, c, s, x: 0, y: 0, match: [], by };
      const m = by === 'hole' ? place(p, board.holes[0].x, board.holes[0].y)
        : by === 'round wall' && board.outer ? place(p, board.outer.x, board.outer.y) : place(p, cx, cy);
      p.x = x - m[0]; p.y = y - m[1];
      if (!out.some(o => o.up === up && Math.abs(o.c - c) + Math.abs(o.s - s) < 1e-3 && Math.hypot(o.x - p.x, o.y - p.y) < 0.02)) out.push(p);
    }
  }
  for (const p of out) {                                          // note any holes that happen to line up
    for (const h of board.holes) {
      const [x, y] = place(p, h.x, h.y), s = cas.spots.find(q => Math.hypot(q.x - x, q.y - y) < HOLE_TOL && fits(h, q));
      if (s) p.match.push({ h, s });
    }
  }
  return out.filter(p => p.match.length < 2);                    // matchHoles has those, placed exactly
}

// ---------- scoring ----------

// Heights at which the board would rest on, or hang from, something flat. z is the board's lower face.
function rests(board, G, p, every) {
  const bins = new Map(), { flat, t } = board;
  let n = 0;
  const add = (z, w) => { const k = Math.round(z * 50), e = bins.get(k) || { n: 0, z: 0 }; e.n += w; e.z += z * w; bins.set(k, e); };
  for (let i = 0; i < flat.length; i += 2 * every) {
    const [x, y] = place(p, flat[i], flat[i+1]), c = cellAt(G, x, y);
    n++;
    if (c >= 0) for (let k = G.start[c]; k < G.start[c+1]; k += 2) { add(G.spans[k+1], 1); add(G.spans[k] - t, 1); }
  }
  for (const { h } of p.match) for (const r of [h.r + 0.2, h.r + 0.6]) for (let a = 0; a < 16; a++) {
    const [x, y] = place(p, h.x + r * Math.cos(a * Math.PI / 8), h.y + r * Math.sin(a * Math.PI / 8)), c = cellAt(G, x, y);
    if (c >= 0) for (let k = G.start[c]; k < G.start[c+1]; k += 2) { add(G.spans[k+1], n / 400); add(G.spans[k] - t, n / 400); }
  }
  return [...bins.values()].filter(e => e.n >= Math.max(2, n * 0.004)).sort((a, b) => b.n - a.n).slice(0, 14).map(e => e.z / e.n);
}

function measure(board, cas, p, z, every) {
  const G = cas.grid, { flat, parts, t } = board, sp = G.spans;
  let hit = 0, n = 0, low = 0, high = 0, touch = 0, under = 0, over = 0;
  for (let i = 0; i < flat.length; i += 2 * every) {
    const [x, y] = place(p, flat[i], flat[i+1]), c = cellAt(G, x, y);
    n++;
    if (c < 0) continue;
    let near = 0, lo = 0, hi = 0;
    for (let k = G.start[c]; k < G.start[c+1]; k += 2) {
      const o = Math.min(sp[k+1], z + t - 0.02) - Math.max(sp[k], z + 0.02);
      if (o > 0) hit += o / t;
      if (Math.abs(sp[k+1] - z) < FLUSH) { near = 1; low++; }
      if (Math.abs(sp[k] - z - t) < FLUSH) { near = 1; high++; }
      if (sp[k] < z) lo = 1; if (sp[k+1] > z + t) hi = 1;
    }
    touch += near; under += lo; over += hi;
  }
  let vol = 0, bad = 0;
  for (let i = 0; i < parts.length; i += 4 * every) {
    const [x, y] = place(p, parts[i], parts[i+1]), c = cellAt(G, x, y);
    const a = p.up > 0 ? z + parts[i+2] : z + t - parts[i+3], b = p.up > 0 ? z + parts[i+3] : z + t - parts[i+2];
    vol += b - a;
    if (c >= 0) for (let k = G.start[c]; k < G.start[c+1]; k += 2) bad += Math.max(0, Math.min(sp[k+1], b - 0.02) - Math.max(sp[k], a + 0.02));
  }
  // How each matched hole is held at this height.
  let held = 0, hold = 0, post = 0, below = 0, above = 0;
  for (const { h, s } of p.match) {
    let on = 0;
    for (const r of [h.r + 0.15, h.r + 0.4, h.r + 0.9]) {
      let q = 0;
      for (let a = 0; a < 16; a++) {
        const [x, y] = place(p, h.x + r * Math.cos(a * Math.PI / 8), h.y + r * Math.sin(a * Math.PI / 8)), c = cellAt(G, x, y);
        if (c >= 0) for (let k = G.start[c]; k < G.start[c+1]; k += 2) {
          const lo = Math.abs(sp[k+1] - z) < FLUSH, hi = Math.abs(sp[k] - z - t) < FLUSH;
          if (lo) below++; if (hi) above++;
          if (lo || hi) { q++; break; }
        }
      }
      on = Math.max(on, q / 16);
    }
    if (on >= 0.25) held++;
    if (s.list.some(r => r.z0 < z + t + 0.6 && r.z1 > z - 0.6)) hold++;
    if (s.list.some(r => !r.hole && r.r > h.r + 0.1 && (Math.abs(r.z1 - z) < 0.1 || Math.abs(r.z0 - z - t) < 0.1))) post++;
  }
  return { flatHit: hit / n, partHit: vol ? bad / vol : 0, touch: touch / n, low, high, held, hold, post, bare: below + above ? (p.up * board.busy > 0 ? below : above) / (below + above) : 0, under: under / n, over: over / n };
}

function score(board, m, p, full) {
  const total = p.match.length ? Math.max(...p.match.map(q => q.h.mates)) : 0;
  const mates = p.match.length ? Math.max(...p.match.map(q => p.match.filter(o => Math.abs(o.h.r - q.h.r) < 0.06).length)) : 0;
  const n = p.match.length, share = n ? m.hold / n : 0;
  m.holes = n * share * (total ? mates / total : 0);
  m.contact = n ? m.held / n : Math.min(1, m.touch / 0.03);
  // Posts that end right at the board were probably put there for it. Boards also tend to rest on the side
  // with fewer parts, but that only settles near ties.
  m.frame = 3 * (1 - Math.exp(-0.7 * m.holes)) + 1.5 * m.contact + 0.1 * m.bare + (n ? 0.8 * m.post / n : 0)
    + (full ? 1.5 * m.walls : 0) - 5 * Math.min(1, Math.max(0, m.flatHit - 0.002) / 0.05);
  return m.frame - 2 * Math.sqrt(Math.min(1, m.partHit / 0.25)) + (full ? 1.5 * m.open : 0);
}

// Slower checks for the short list: is it inside the walls, and do connectors face openings?
function surroundings(board, cas, p, z, m) {
  const G = cas.grid, mid = z + board.t / 2;
  let near = 0;
  for (const [x, y, nx, ny] of board.rim) {
    const [a, b] = place(p, x, y), dx = p.c * nx - p.s * p.up * ny, dy = p.s * nx + p.c * p.up * ny;
    const d = rayOut(G, a + dx * 0.3, b + dy * 0.3, mid, dx, dy);
    if (d < Infinity) near += 1 / (1 + d / 15);
  }
  m.walls = 0.6 * (board.rim.length ? near / board.rim.length : 0) + 0.2 * m.under + 0.2 * m.over;
  let open = 0, w = 0;
  m.snug = 0; m.blocked = 0;
  for (const q of board.plugs) {
    const { e } = q, lo = q.dx ? e.y0 : e.x0, hi = q.dx ? e.y1 : e.x1, out = q.face - q.deep;
    const clear = (a, h) => {                                     // can you see out from here?
      const [x, y] = place(p, q.dx ? q.dx * out : a, q.dy ? q.dy * out : a);
      return rayOut(G, x, y, p.up > 0 ? z + h : z + board.t - h, p.c * q.dx - p.s * p.up * q.dy, p.s * q.dx + p.c * p.up * q.dy) === Infinity ? 1 : 0;
    };
    let free = 0, wide = 0;
    for (let i = 0; i < 6; i++) for (let j = 0; j < 5; j++) free += clear(lo + (0.18 + 0.128 * i) * (hi - lo), e.z0 + (0.18 + 0.16 * j) * (e.z1 - e.z0));
    for (let i = 0; i < 6; i++) {                                 // and from 2 mm outside the connector's outline?
      const a = lo + (hi - lo) * (i + 0.5) / 6, h = e.z0 + (e.z1 - e.z0) * (i + 0.5) / 6;
      wide += clear(a, e.z0 - 2) + clear(a, e.z1 + 2) + clear(lo - 2, h) + clear(hi + 2, h);
    }
    free /= 30; open += q.w * free; w += q.w;
    if (q.w >= 0.6 && free > 0.7 && wide / 24 < 0.5) m.snug++;    // an opening made for this connector
    if (q.w === 1 && free < 0.6) m.blocked++;
  }
  m.open = open / Math.max(1, w);
}

// ---------- putting it together ----------

function toMatrix(board, cas, p, z) {
  const P = [[p.c, -p.s * p.up, 0], [p.s, p.c * p.up, 0], [0, 0, p.up]], T = [p.x, p.y, p.up > 0 ? z : z + board.t];
  const { F: B, origin: o } = board, { F: C } = cas, R = [];
  for (let i = 0; i < 3; i++) R.push([0, 1, 2].map(j => {
    let v = 0;
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) v += C[a][i] * P[a][b] * B[b][j];
    return v;
  }));
  const seat = [0, 1, 2].map(i => C[0][i] * T[0] + C[1][i] * T[1] + C[2][i] * T[2]);
  // Rotation is about the middle of the board, so rounding a near-square turn leaves the board where it was.
  const cx = (board.box.x0 + board.box.x1) / 2, cy = (board.box.y0 + board.box.y1) / 2;
  const mid = [0, 1, 2].map(i => o[i] + B[0][i] * cx + B[1][i] * cy);
  const goal = [0, 1, 2].map(i => dot(R[i], mid) - dot(R[i], o) + seat[i]);
  if (R.every(r => r.every(v => Math.abs(v - Math.round(v)) < 2e-4))) R.forEach(r => r.forEach((v, j) => r[j] = Math.round(v) || 0));
  const t = goal.map((v, i) => v - dot(R[i], mid));
  return [R[0][0], R[1][0], R[2][0], 0, R[0][1], R[1][1], R[2][1], 0, R[0][2], R[1][2], R[2][2], 0, t[0], t[1], t[2], 1];
}
const apply = (m, p) => [0, 1, 2].map(i => m[i] * p[0] + m[4+i] * p[1] + m[8+i] * p[2] + m[12+i]);
const IDENTITY = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];

// Biggest distance any board corner moves between two placements.
function shift(board, a, b) {
  let d = 0;
  for (const x of [board.box.x0, board.box.x1]) for (const y of [board.box.y0, board.box.y1]) for (const z of [0, board.t]) {
    const p = [0, 1, 2].map(i => board.origin[i] + board.F[0][i] * x + board.F[1][i] * y + board.F[2][i] * z);
    const q = apply(a, p), r = apply(b, p);
    d = Math.max(d, Math.hypot(q[0] - r[0], q[1] - r[1], q[2] - r[2]));
  }
  return d;
}

// Height difference between two placements that are otherwise the same, else 0.
const gapTo = (a, b) => a.cas === b.cas && a.p.up === b.p.up && Math.abs(a.p.c - b.p.c) + Math.abs(a.p.s - b.p.s) < 0.02
  && Math.hypot(a.p.x - b.p.x, a.p.y - b.p.y) < 0.3 ? Math.abs(a.z - b.z) : 0;
// How far the worst matched hole is from its post.
const misfit = p => Math.max(0, ...p.match.map(({ h, s }) => { const [x, y] = place(p, h.x, h.y); return Math.hypot(x - s.x, y - s.y); }));

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
function describe(c) {
  const n = c.p.match.length;
  if (n >= 2 || (n && c.p.by === 'hole')) {
    const kinds = c.p.match.map(q => fits(q.h, q.s)), pegs = kinds.filter(k => k === 'peg').length, screws = kinds.filter(k => k === 'screw hole').length;
    return `Matched ${plural(n, 'board hole')} to ${plural(n, pegs * 2 >= n ? 'peg' : screws * 2 >= n ? 'screw hole' : 'post')}`;
  }
  return c.p.by === 'middle' ? 'No holes or walls match, so this position is only a rough guess'
    : c.p.by === 'round wall' ? 'Centred the board in the round part of the case' : 'Centred the board between the case walls';
}
// How an alternative differs from the first choice.
function differs(board, first, other) {
  const a = first.matrix, b = other.matrix, gap = gapTo(first, other);
  if (gap > 0.05) return `The board ${gap.toFixed(1)} mm higher or lower`;
  const n = board.F[2], turnN = m => [0, 1, 2].map(i => m[i] * n[0] + m[4+i] * n[1] + m[8+i] * n[2]);
  if (dot(turnN(a), turnN(b)) < 0) return 'The board with its other side up';
  const x = board.F[0], go = m => [0, 1, 2].map(i => m[i] * x[0] + m[4+i] * x[1] + m[8+i] * x[2]);
  const deg = Math.round(Math.acos(clamp(dot(go(a), go(b)), -1, 1)) * 180 / Math.PI);
  if (dot(turnN(a), turnN(b)) < 0.99) return 'The board standing at a different angle';
  return deg > 1 ? `The board turned round ${deg} degrees` : 'The board in a different spot, the same way round';
}

function boxCentre(geoms) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const g of geoms) for (let i = 0; i < g.tri.length; i++) { const k = i % 3; if (g.tri[i] < lo[k]) lo[k] = g.tri[i]; if (g.tri[i] > hi[k]) hi[k] = g.tri[i]; }
  return { mid: lo.map((v, i) => (v + hi[i]) / 2), size: Math.max(...lo.map((v, i) => hi[i] - v)) };
}

export function lineUp(boardParts, caseParts) {
  const read = parts => parts.flatMap(p => p.meshes.map(m => readMesh(m, `${p.name || ''} ${m.name || ''}`))).filter(g => g.n);
  const bg = read(boardParts);
  let cg = read(caseParts);
  const giveUp = how => {
    const m = IDENTITY.slice();
    if (bg.length && cg.length) { const a = boxCentre(bg).mid, b = boxCentre(cg).mid; for (let i = 0; i < 3; i++) m[12+i] = b[i] - a[i]; }
    return { matrix: m, confidence: 'low', how, alternatives: [] };
  };
  if (!bg.length || !cg.length) return giveUp('One of the files has no shapes to line up.');
  const board = readBoard(bg);
  if (!board) return giveUp('Could not find a flat board in the board file, so it was put in the middle of the case.');

  // Some people export the case with the board still in it. Leave that copy out.
  let copy = false;
  const same = (a, b) => Math.abs(a.total - b.total) < 5e-4 * b.total;
  if (cg.length > 1 && cg.some(g => same(g, board.g) && findSlab([g])) && cg.some(g => !bg.some(b => same(g, b)))) {
    copy = true; cg = cg.filter(g => !bg.some(b => same(g, b)));
  }

  const bounds = boxCentre(cg).size, found = [];
  const consider = (cas, list, keep) => {
    const quick = Math.max(1, Math.floor(board.flat.length / 2 / 500));
    const tried = [];
    for (const p of list) {
      const best = [];
      for (const z of p.z !== undefined ? [p.z] : rests(board, cas.grid, p, quick)) {
        const m = measure(board, cas, p, z, quick);
        best.push({ cas, p, z, s: score(board, m, p, false) });
      }
      tried.push(...best.sort((a, b) => b.s - a.s).slice(0, 3));
    }
    for (const c of tried.sort((a, b) => b.s - a.s).slice(0, keep)) {
      c.m = measure(board, cas, c.p, c.z, 1);
      surroundings(board, cas, c.p, c.z, c.m);
      c.s = score(board, c.m, c.p, true);
      c.matrix = toMatrix(board, cas, c.p, c.z);
      found.push(c);
    }
  };

  const axes = caseAxes(cg);
  for (const [i, axis] of axes.entries()) {
    if (i >= 3 && found.some(c => c.m.holes >= 3 && c.m.contact > 0.7)) break;    // the first three settled it
    const cas = readCase(cg, axis, bounds);
    // Where the board already is, if its flat side is square to this direction.
    const up = dot(board.F[2], axis);
    if (Math.abs(up) > 0.999999) {
      const o = board.origin, x = board.F[0], c = dot(x, cas.F[0]), s = dot(x, cas.F[1]);
      const p = { up: Math.sign(up), c, s, x: dot(o, cas.F[0]), y: dot(o, cas.F[1]), match: [], here: true };
      p.z = up > 0 ? dot(o, axis) : dot(o, axis) - board.t;
      for (const h of board.holes) {
        const [hx, hy] = place(p, h.x, h.y), q = cas.spots.find(q => Math.hypot(q.x - hx, q.y - hy) < HOLE_TOL && fits(h, q));
        if (q) p.match.push({ h, s: q });
      }
      consider(cas, [p], 1);
    }
    consider(cas, matchHoles(board, cas), 30);
    consider(cas, matchWalls(board, cas), 30);
  }

  // Best first, one entry per placement. Resting on the other side of a small gap counts as another placement.
  const here = found.find(c => c.p.here), ranked = [];
  const twin = (a, b) => shift(board, a.matrix, b.matrix) < 0.5 && !(gapTo(a, b) > 0.05 && b.m.contact > 0.7);
  for (const c of found.filter(c => !c.p.here).sort((a, b) => b.s - a.s)) if (!ranked.some(o => twin(o, c))) ranked.push(c);

  let best = ranked[0], how, sure = false;
  const inline = here && here.p.match.length >= 2 && here.m.holes >= 1.9, close = here && best && shift(board, best.matrix, IDENTITY) < 1;
  // Faces meeting exactly at some height other than zero is no accident. At zero it may just be how both were drawn.
  const meets = here && here.m.partHit < 0.5 && Math.abs(here.m.low > here.m.high ? here.z : here.z + board.t) > 0.05;
  if (here && here.m.flatHit < 0.02 && (inline || here.m.walls > 0.2) && (here.m.contact > 0.5 || (inline && close)) && (inline || meets || !best || close || best.s < here.s + 0.3)) {
    // The two files share coordinates. That is how they were meant to go, even if something clashes.
    here.matrix = IDENTITY.slice(); best = here;
    sure = inline || meets || (here.m.snug > 0 && !here.m.blocked && here.m.partHit < 0.05);
    how = 'The two files already line up, so the board was left where it was'
      + (copy ? ', but the case file seems to have a board in it already.' : sure ? '.' : ', but please check it.');
  } else {
    if (!best) return giveUp('Could not find a place for the board, so it was put in the middle of the case.');
    const m = best.m, n = best.p.match.length, rest = ranked.slice(1), out = misfit(best.p);
    // A slight cut into the board may be the very mistake being looked for, so it doesn't rule a placement out here.
    const forgiving = o => o.flatHit < 0.15 ? o.frame + 5 * Math.min(1, Math.max(0, o.flatHit - 0.002) / 0.05) : o.frame;
    const lead = Math.min(Infinity, ...rest.map(c => best.s - c.s)), frame = Math.min(Infinity, ...rest.map(c => m.frame - forgiving(c.m)));
    // If the holes and walls alone don't settle it, a connector has to sit in an opening made for it.
    const settled = lead > MARGIN && (frame > MARGIN || (m.snug > 0 && !m.blocked && m.partHit < 0.05));
    const holes = n >= 3 ? m.holes >= 2.9 : n === 2 && m.holes >= 1.9 && m.walls > 0.4;
    sure = settled && holes && m.contact > 0.7 && m.flatHit < 0.01 && m.partHit < 0.1 && out < 0.06 && !copy;
    const near = rest.find(c => gapTo(best, c) > 0.05 && best.s - c.s <= MARGIN);
    how = describe(best) + (sure ? (frame > MARGIN ? '.' : ', and a connector to its opening.') : copy ? ', but the case file seems to have a board in it already.'
      : near ? `, but it could sit ${gapTo(best, near).toFixed(1)} mm higher or lower.`
      : !settled ? '. It could go other ways too.'
      : n >= 2 && out >= 0.06 ? `, but they are up to ${Math.max(0.1, out).toFixed(1)} mm out of line.`
      : m.flatHit >= 0.01 ? ', but the board cuts into the case there.' : ', but please check it.');
  }
  const others = ranked.filter(c => c !== best && !twin(best, c) && c.s > best.s - 4).slice(0, 3);
  const answer = {
    matrix: best.matrix, confidence: sure ? 'high' : 'low', how,
    alternatives: others.map(c => ({ matrix: c.matrix, confidence: 'low', how: `${differs(board, best, c)}.`, alternatives: [] })),
  };
  // For the tests: set lineUp.debug = true to see every placement that was scored.
  if (lineUp.debug) answer.debug = { ranked, best, here, board, axes, lead: ranked.length > 1 ? ranked[0].s - ranked[1].s : 9 };
  return answer;
}
