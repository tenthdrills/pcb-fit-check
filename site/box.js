// A plain box that stands in for a case file: a floor, a lid and four walls round the inside size a visitor types in.
// The box lies on the XY plane with its middle at 0,0 and the top of its floor at Z 0. Its long side runs along X.
import { boardOf } from './plugs.js';

const WALL = 2;
const span = (parts, axis) => {
  let lo = Infinity, hi = -Infinity;
  for (const p of parts) for (const m of p.meshes) for (let i = axis; i < m.positions.length; i += 3) { const v = m.positions[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
  return [lo, hi];
};
const up = v => Math.ceil(v * 10 - 1e-6) / 10;

// Which way the board lies in its file, and the smallest box that clears it and its parts by `room` mm.
// The bare board sits in the middle, so a socket that hangs over one edge makes the box longer at both ends.
export function boxPlan(parts, room = 1) {
  const b = boardOf(parts), n = b.normal, mid = b.min.map((v, k) => v + b.size[k] / 2);
  const reach = axis => { const [lo, hi] = span(parts, axis); return Math.max(hi - mid[axis], mid[axis] - lo); };
  const [long, short] = [(n + 1) % 3, (n + 2) % 3].sort((p, q) => reach(q) - reach(p) || p - q);
  const [lo, hi] = span(parts, n), u = Math.max(3, up(b.min[n] - lo + room));
  return { n, long, short, mid, under: b.min[n], least: { l: up(2 * (reach(long) + room)), w: up(2 * (reach(short) + room)), h: up(u + hi - b.min[n] + room), u } };
}

// Lays the board flat in the middle of the box, long side along long side, with its underside size.u above the floor.
export function placeInBox(parts, size) {
  const { n, long, short, mid, under } = boxPlan(parts), m = new Array(16).fill(0);
  const s = (short - long + 3) % 3 === 1 ? 1 : -1;                           // keeps it a turn, never a mirror image
  m[4 * long] = 1; m[4 * short + 1] = s; m[4 * n + 2] = 1; m[15] = 1;
  m[12] = -mid[long]; m[13] = -s * mid[short]; m[14] = size.u - under;
  return m;
}

function block(name, lo, hi) {
  const positions = [], normals = [], indices = [];
  for (let a = 0; a < 3; a++) for (const side of [0, 1]) {
    const u = (a + 1) % 3, v = (a + 2) % 3, at = positions.length / 3;
    for (const [i, j] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      const p = [0, 0, 0], q = [0, 0, 0];
      p[a] = side ? hi[a] : lo[a]; p[u] = i ? hi[u] : lo[u]; p[v] = j ? hi[v] : lo[v]; q[a] = side ? 1 : -1;
      positions.push(...p); normals.push(...q);
    }
    indices.push(...(side ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]).map(i => at + i));
  }
  return { name, meshes: [{ positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint32Array(indices) }] };
}
export function boxParts({ l, w, h }) {
  const x = Math.max(l, w) / 2, y = Math.min(l, w) / 2, t = WALL;
  return [
    block('Box floor', [-x - t, -y - t, -t], [x + t, y + t, 0]),
    block('Box lid', [-x - t, -y - t, h], [x + t, y + t, h + t]),
    block('Box left wall', [-x - t, -y - t, 0], [-x, y + t, h]),
    block('Box right wall', [x, -y - t, 0], [x + t, y + t, h]),
    block('Box front wall', [-x, -y - t, 0], [x, -y, h]),
    block('Box back wall', [-x, y, 0], [x, y + t, h]),
  ];
}
