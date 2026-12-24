// Works out what a clicked triangle belongs to: a flat face, or a round hole or post.
// Used for "Match two faces". No page code in here.

const cache = new WeakMap();
const sub = (a, b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]], dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const unit = a => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };

// Neighbours of every triangle, matching corners by position since files repeat them.
function topology(mesh) {
  let t = cache.get(mesh);
  if (t) return t;
  const { positions: p, indices: q } = mesh, ids = new Map(), n = q.length / 3, edges = new Map(), next = Array.from({ length: n }, () => []);
  const id = v => { const k = [0,1,2].map(i => Math.round(p[3*v+i] * 1e4)).join(); let r = ids.get(k); if (r === undefined) ids.set(k, r = ids.size); return r; };
  const at = v => [p[3*v], p[3*v+1], p[3*v+2]], normals = [];
  for (let t = 0; t < n; t++) {
    const [a, b, c] = [q[3*t], q[3*t+1], q[3*t+2]];
    normals.push(unit(cross(sub(at(b), at(a)), sub(at(c), at(a)))));
    const w = [id(a), id(b), id(c)];
    for (let i = 0; i < 3; i++) {
      const u = w[i], v = w[(i + 1) % 3];
      if (u === v) continue;
      const k = u < v ? u + '_' + v : v + '_' + u, o = edges.get(k);
      if (o === undefined) edges.set(k, t); else { next[o].push(t); next[t].push(o); }
    }
  }
  cache.set(mesh, t = { next, normals, at });
  return t;
}
function region(topo, seed, join) {
  const seen = new Set([seed]), list = [seed];
  for (let i = 0; i < list.length; i++) for (const t of topo.next[list[i]]) if (!seen.has(t) && join(list[i], t)) { seen.add(t); list.push(t); }
  return list;
}

export function faceAt(mesh, seed) {
  const topo = topology(mesh), { normals: N, at } = topo, q = mesh.indices;
  const corners = l => l.flatMap(t => [0,1,2].map(i => at(q[3*t+i])));
  const flat = region(topo, seed, (_, t) => dot(N[seed], N[t]) > 0.99995);
  const bent = region(topo, seed, (a, t) => dot(N[a], N[t]) > 0.8);
  // A round face: every normal is square to one axis, and the corners sit on one circle round it.
  if (bent.length > flat.length) {
    let axis = null, best = 0.05;
    for (const t of bent) { const c = cross(N[seed], N[t]), l = Math.hypot(...c); if (l > best) { best = l; axis = unit(c); } }
    if (axis) {
      const wall = region(topo, seed, (a, t) => dot(N[a], N[t]) > 0.8 && Math.abs(dot(N[t], axis)) < 0.02);
      const u = unit(cross(axis, Math.abs(axis[0]) < 0.9 ? [1,0,0] : [0,1,0])), v = cross(axis, u);
      const c = circle(corners(wall).map(p => [dot(p, u), dot(p, v)]));
      if (c && c.off < Math.max(0.01, c.r * 0.01)) {
        const along = corners(wall).map(p => dot(p, axis)), mid = (along.reduce((a, b) => Math.min(a, b)) + along.reduce((a, b) => Math.max(a, b))) / 2;
        return { kind: 'round', point: [0,1,2].map(i => u[i] * c.x + v[i] * c.y + axis[i] * mid), dir: axis, radius: c.r, triangles: wall };
      }
    }
  }
  // A flat face, unless it is one strip of a curved surface.
  const soft = flat.some(t => topo.next[t].some(o => { const d = dot(N[t], N[o]); return d < 0.99995 && d > 0.8; }));
  if (soft && flat.length <= 2 && bent.length > 8) return null;
  return { kind: 'flat', point: at(q[3*seed]), dir: N[seed], triangles: flat };
}

function circle(pts) {                          // least-squares circle, centred first to keep the sums small
  const n = pts.length, mx = pts.reduce((s, p) => s + p[0], 0) / n, my = pts.reduce((s, p) => s + p[1], 0) / n;
  let uu = 0, uv = 0, vv = 0, uz = 0, vz = 0, zz = 0;
  for (const [x, y] of pts) { const a = x - mx, b = y - my, z = a*a + b*b; uu += a*a; uv += a*b; vv += b*b; uz += a*z; vz += b*z; zz += z; }
  const d = uu * vv - uv * uv;
  if (d < 1e-9 * (uu + vv) ** 2) return null;
  const a = (uz * vv - vz * uv) / d / 2, b = (vz * uu - uz * uv) / d / 2, r = Math.sqrt(a*a + b*b + zz / n);
  return { x: a + mx, y: b + my, r, off: Math.max(...pts.map(p => Math.abs(Math.hypot(p[0] - mx - a, p[1] - my - b) - r))) };
}

// How far to move the board so its face meets the case's. Points are arrays or vectors, in case coordinates.
export function mate(board, cas) {
  const a = [...board.point], b = [...cas.point], n = [...board.dir], m = [...cas.dir];
  if (board.kind !== cas.kind) return { error: 'Pick two flat faces, or two round ones. This is one of each.' };
  if (Math.abs(dot(n, m)) < 0.9998) return { error: 'Those two don\'t point the same way. Turn the board first, then match them.' };
  const d = sub(b, a), along = dot(d, m);
  return { move: m.map((v, i) => board.kind === 'flat' ? v * along : d[i] - v * along) };
}
