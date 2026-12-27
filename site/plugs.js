// Finds the sockets on a board and says how much room the plug and cable for each one take up.
// No page code in here, so the tests can run it directly. All lengths are millimetres, in the board file's own axes.

// w, h: size of the plug's body, the part you hold. body: its length. out: how far the plug and a straight piece of cable reach.
// gap: how far the body stays off the socket when the plug is fully in. r: rounding of the body's edges.
// limit: w and h are the largest the connector's standard allows. Without it they are the size of an ordinary moulded cable.
export const TYPES = {
  usbc:   { label: 'USB-C', w: 12.35, h: 6.5, r: 3.25, body: 25, out: 40, cable: 5, gap: 0.5, limit: true },
  microb: { label: 'Micro-USB', w: 10.6, h: 8.5, r: 1, body: 25, out: 40, cable: 5, gap: 0.5, limit: true },
  minib:  { label: 'Mini-USB', w: 11, h: 9, r: 1, body: 25, out: 40, cable: 5, gap: 0.5 },
  usba:   { label: 'USB-A', w: 16, h: 8, r: 1, body: 35, out: 50, cable: 5, gap: 0.5, limit: true },
  usbb:   { label: 'USB-B', w: 11.5, h: 10.5, r: 1, body: 30, out: 45, cable: 5, gap: 0.5, limit: true },
  hdmi:   { label: 'HDMI', w: 21, h: 11.5, r: 1, body: 35, out: 60, cable: 8, gap: 0.5 },
  rj45:   { label: 'Network (RJ45)', w: 14, h: 14, r: 1, body: 20, out: 45, cable: 6, gap: 0 },
  barrel: { label: 'DC barrel', w: 11, h: 11, r: 5.5, body: 25, out: 40, cable: 5, gap: 0 },
  audio:  { label: '3.5 mm audio', w: 9, h: 9, r: 4.5, body: 20, out: 35, cable: 4, gap: 0 },
  other:  { label: 'Other', w: 0, h: 0, r: 0, body: 20, out: 20, cable: 0, gap: 0 },
};
const NAMES = [                                // the first one that fits decides
  ['minib', /mini[\s_-]*usb|usb[\s_-]*mini/i],
  ['microb', /micro[\s_-]*usb|usb[\s_-]*(micro|3?[\s_-]*micro)/i],
  ['usbc', /usb[\s_-]*(type[\s_-]*)?c(?![a-z])|type[\s_-]*c(?![a-z])|usb4\d{3}(?!\d)/i],
  ['usba', /usb[\s_-]*(type[\s_-]*)?a(?![a-z])/i],
  ['usbb', /usb[\s_-]*(type[\s_-]*)?b(?![a-z])/i],
  ['hdmi', /(?<!mini[\s_-]*|micro[\s_-]*)hdmi(?![\s_-]*(mini|micro|c|d)(?![a-z]))/i],
  ['rj45', /rj[\s_-]*45/i],
  ['barrel', /barrel[\s_-]*jack|(dc|power)[\s_-]*(power[\s_-]*)?jack|dc[\s_-]*00[25]/i],
  ['audio', /3[.,_]?5[\s_-]*mm.*(jack|audio|phone)|(jack|audio|phone).*3[.,_]?5[\s_-]*mm|pj[\s_-]*3\d\d/i],
];
const NOT = /plug|male(?<!female)|cable|(?<!inter)connector[\s_-]*cover|esd|protect|charger|controller|bridge|transceiver|driver/i;   // a USB-C controller is a chip, not a socket
const LIKELY = /^(j|p|cn|con|x|usb|k)\d+\b|conn|socket|header|jst|jack|terminal|receptacle|plug|molex/i;

export function typeOf(part) {
  const said = [part.name, part.kind || ''].join(' ');
  return NOT.test(said) ? null : NAMES.find(([, re]) => re.test(said))?.[0] || null;
}
export const likely = part => LIKELY.test(part.name) || LIKELY.test(part.kind || '');

function boxOf(parts) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) for (const m of p.meshes) for (let i = 0; i < m.positions.length; i++) { const v = m.positions[i], k = i % 3; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
  return { min, max, size: max.map((v, k) => v - min[k]) };
}
// The bare board: the part called that, or else the one that covers the most ground.
export function boardOf(parts) {
  const boxes = parts.map(p => boxOf([p])), ground = b => { const s = [...b.size].sort((x, y) => y - x); return s[0] * s[1]; };
  let i = parts.findIndex(p => /^(board|pcb)$/i.test(p.name));
  if (i < 0) i = boxes.reduce((best, b, k) => ground(b) > ground(boxes[best]) ? k : best, 0);
  return { part: i, ...boxes[i], normal: boxes[i].size.indexOf(Math.min(...boxes[i].size)) };
}

// Looks at a part straight on from one side. depth: how far in the first surface is, for each cell of a grid.
function lookAt(part, dir) {
  const axis = dir >> 1, sign = dir & 1 ? -1 : 1, U = (axis + 1) % 3, V = (axis + 2) % 3, b = boxOf([part]);
  const cell = Math.max(0.1, b.size[U] / 160, b.size[V] / 160), nu = Math.ceil(b.size[U] / cell) + 2, nv = Math.ceil(b.size[V] / cell) + 2;
  const front = sign > 0 ? b.max[axis] : -b.min[axis], depth = new Float32Array(nu * nv).fill(Infinity), u0 = b.min[U] - cell, v0 = b.min[V] - cell;
  for (const { positions: p, indices: q } of part.meshes) for (let t = 0; t < q.length; t += 3) {
    const [a, c, d] = [q[t] * 3, q[t+1] * 3, q[t+2] * 3];
    const au = (p[a+U] - u0) / cell, av = (p[a+V] - v0) / cell, bu = (p[c+U] - u0) / cell, bv = (p[c+V] - v0) / cell, cu = (p[d+U] - u0) / cell, cv = (p[d+V] - v0) / cell;
    const area = (bu - au) * (cv - av) - (bv - av) * (cu - au);
    if (Math.abs(area) < 1e-9) continue;
    const i1 = Math.min(nu - 1, Math.floor(Math.max(au, bu, cu))), j1 = Math.min(nv - 1, Math.floor(Math.max(av, bv, cv)));
    for (let j = Math.max(0, Math.floor(Math.min(av, bv, cv))); j <= j1; j++) for (let i = Math.max(0, Math.floor(Math.min(au, bu, cu))); i <= i1; i++) {
      const x = i + 0.5, y = j + 0.5;
      const r = ((bu - x) * (cv - y) - (bv - y) * (cu - x)) / area, s = ((cu - x) * (av - y) - (cv - y) * (au - x)) / area, k = 1 - r - s;
      if (r < -1e-6 || s < -1e-6 || k < -1e-6) continue;
      const w = front - sign * (r * p[a+axis] + s * p[c+axis] + k * p[d+axis]);
      if (w < depth[j * nu + i]) depth[j * nu + i] = w;
    }
  }
  return { axis, sign, U, V, front, cell, nu, nv, depth, u0, v0 };
}
const DEEP = 1.5;                              // a mouth is at least this deep
// The mouth of a socket seen from one side: the biggest hollow with a rim all the way round it.
function mouth(view) {
  const { nu, nv, depth, cell, u0, v0 } = view, seen = new Uint8Array(nu * nv), next = c => [c % nu ? c - 1 : -1, (c + 1) % nu ? c + 1 : -1, c - nu, c + nu].filter(k => k >= 0 && k < nu * nv);
  const fill = start => {
    const list = start.filter(c => !seen[c] && depth[c] > DEEP); list.forEach(c => { seen[c] = 1; });
    for (let i = 0; i < list.length; i++) for (const c of next(list[i])) if (!seen[c] && depth[c] > DEEP) { seen[c] = 1; list.push(c); }
    return list;
  };
  const edge = []; for (let c = 0; c < nu * nv; c++) if (c < nu || c >= nu * (nv - 1) || c % nu === 0 || c % nu === nu - 1) edge.push(c);
  fill(edge);                                  // everything open to the outside is not a mouth
  const holes = [];
  for (let c = 0; c < nu * nv; c++) {
    if (seen[c] || depth[c] <= DEEP) continue;
    const list = fill([c]), us = list.map(k => k % nu), vs = list.map(k => Math.floor(k / nu));
    const lim = a => a.reduce(([lo, hi], v) => [Math.min(lo, v), Math.max(hi, v)], [Infinity, -Infinity]), [i0, i1] = lim(us), [j0, j1] = lim(vs);
    const h = { i0, i1, j0, j1, list };
    // The tongue of a USB-A socket can cut its mouth in two flat halves. They count as one.
    const half = (g, a0, a1, b0, b1) => Math.abs(g[a0] - h[a0]) + Math.abs(g[a1] - h[a1]) < 1 / cell && Math.max(g[b0] - h[b1], h[b0] - g[b1]) < 2.2 / cell && Math.max(g[b1] - g[b0], h[b1] - h[b0]) < 3 / cell;
    const twin = holes.find(g => half(g, 'i0', 'i1', 'j0', 'j1') || half(g, 'j0', 'j1', 'i0', 'i1'));
    if (twin) Object.assign(twin, { i0: Math.min(i0, twin.i0), i1: Math.max(i1, twin.i1), j0: Math.min(j0, twin.j0), j1: Math.max(j1, twin.j1), list: twin.list.concat(list) }); else holes.push(h);
  }
  let best = null;
  for (const { i0, i1, j0, j1, list } of holes) {
    const du = (i1 - i0 + 1) * cell, dv = (j1 - j0 + 1) * cell, ds = list.map(k => Math.min(depth[k], 20)).sort((x, y) => x - y);
    if (Math.min(du, dv) < 1.2 || list.length * cell * cell < 3) continue;
    let rim = Infinity; const pad = Math.ceil(0.6 / cell);
    for (let j = Math.max(0, j0 - pad); j <= Math.min(nv - 1, j1 + pad); j++) for (let i = Math.max(0, i0 - pad); i <= Math.min(nu - 1, i1 + pad); i++) rim = Math.min(rim, depth[j * nu + i]);
    const m = { u: u0 + (i0 + i1 + 1) / 2 * cell, v: v0 + (j0 + j1 + 1) / 2 * cell, du, dv, rim, deep: ds[ds.length >> 1] - rim };
    if (!best || du * dv > best.du * best.dv) best = m;
  }
  return best;
}
// Where a plug meets a part that faces one of the six ways: middle of the front, which way is wide, and size of the mouth.
export function aim(part, dir, normal, view = lookAt(part, dir), hole = mouth(view), type = '') {
  let m = hole;
  if (!m || (type === 'usba' && Math.min(m.du, m.dv) < 3)) {   // a filled-in model, or a USB-A mouth half filled by its tongue: use the outline of its front
    let i0 = Infinity, i1 = -Infinity, j0 = Infinity, j1 = -Infinity;
    for (let c = 0; c < view.depth.length; c++) if (view.depth[c] < 0.5) { const i = c % view.nu, j = Math.floor(c / view.nu); i0 = Math.min(i0, i); i1 = Math.max(i1, i); j0 = Math.min(j0, j); j1 = Math.max(j1, j); }
    if (i1 < i0) i0 = j0 = 0, i1 = view.nu - 1, j1 = view.nv - 1;
    m = { u: view.u0 + (i0 + i1 + 1) / 2 * view.cell, v: view.v0 + (j0 + j1 + 1) / 2 * view.cell, du: (i1 - i0 + 1) * view.cell, dv: (j1 - j0 + 1) * view.cell, rim: 0, deep: 0 };
  }
  const at = [0, 0, 0]; at[view.U] = m.u; at[view.V] = m.v; at[view.axis] = view.sign * (view.front - m.rim);
  const alike = Math.max(m.du, m.dv) < 1.25 * Math.min(m.du, m.dv);   // nearly square: wide means along the board
  const wide = alike ? (view.U === normal ? view.V : view.U) : m.du > m.dv ? view.U : view.V;
  return { dir, at, wide, mouth: wide === view.U ? [m.du, m.dv] : [m.dv, m.du], found: !!hole };
}
// Which way a socket faces. Null when neither its shape nor its place on the board says.
export function facing(part, board, type) {
  const b = boxOf([part]), n = board.normal, below = (b.min[n] + b.max[n]) / 2 < (board.min[n] + board.max[n]) / 2;
  let best = null;
  for (let dir = 0; dir < 6; dir++) {
    const axis = dir >> 1, sign = dir & 1 ? -1 : 1;
    if (axis === n && sign > 0 === below) continue;                   // that way is the board itself
    const view = lookAt(part, dir), hole = mouth(view);
    const past = sign > 0 ? b.max[axis] - board.max[axis] : board.min[axis] - b.min[axis], edge = axis !== n && past > -3;
    const score = hole ? hole.du * hole.dv * Math.min(hole.deep, 8) * (edge ? 4 : 1) : edge ? 0.001 * (4 + past) : 0;
    if (score > (best?.score || 0)) best = { score, view, hole, dir };
  }
  return best && aim(part, best.dir, n, best.view, best.hole, type);
}

export function plugFor(part, board, type, dir) {
  const spot = dir === undefined ? facing(part, board, type) || aim(part, board.normal * 2, board.normal) : aim(part, dir, board.normal, undefined, undefined, type), t = TYPES[type];
  const size = t.w ? [t.w, t.h] : spot.mouth.map(v => +Math.max(v, 1).toFixed(1));
  return { ...spot, type, w: size[0], h: size[1], out: t.out };
}
// Every socket that is known by its name, with the plug that goes in it.
export function findPlugs(parts) {
  if (parts.length < 2) return [];
  const board = boardOf(parts), found = [];
  parts.forEach((part, i) => {
    const type = i === board.part ? null : typeOf(part);
    if (!type) return;
    found.push({ part: i, name: part.name, on: !!facing(part, board), ...plugFor(part, board, type) });
  });
  return found;
}
// The plug as the engine and the picture need it: a rounded body and then a round cable, standing on the socket's front.
export function shapeOf(plug) {
  const t = TYPES[plug.type], { w, h, out } = plug, body = Math.min(out, t.body), end = Math.max(out, t.gap + 0.5);
  const same = Math.abs(w - t.w) < 1e-9 && Math.abs(h - t.h) < 1e-9, most = Math.min(w, h) / 2;
  const r = same ? Math.min(t.r, most) : t.r * 2 >= Math.min(t.w, t.h) && t.w ? most : Math.min(t.r, most);
  const x = [0, 0, 0], z = [0, 0, 0]; x[plug.wide] = 1; z[plug.dir >> 1] = plug.dir & 1 ? -1 : 1;
  const y = [z[1]*x[2] - z[2]*x[1], z[2]*x[0] - z[0]*x[2], z[0]*x[1] - z[1]*x[0]];
  return { part: plug.part, w, h, r, from: t.gap, body: Math.max(body, t.gap + 0.5), out: end, cable: Math.min(t.cable, w, h), matrix: [...x, 0, ...y, 0, ...z, 0, ...plug.at, 1] };
}
