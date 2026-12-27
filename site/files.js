// Turns uploaded files into parts: [{name, meshes:[{positions, normals, indices, color}]}]

const DULL = /^(solid|compound|shape|part|body|component|extruded|open cascade.*|root|assembly|unnamed|step( ap\d+.*)?|=>.*|nauo|next assembly.*|)[\s_\d.:()-]*$/i;
const REF = /^[A-Z]{1,5}\d{1,4}$/i;            // U1, J2, LED12
const LAYER = /^(top|bottom|inner\w*?)(copper|track|silkscreen|soldermask|paste)/i;
const SOLID = /^(MANIFOLD_SOLID_BREP|BREP_WITH_VOIDS|FACETED_BREP)$/;

const unescape = s => s.replace(/[\r\n]/g, '').replace(/''/g, "'")
  .replace(/\\X2\\([\dA-F]*)\\X0\\/gi, (_, h) => h.replace(/.{4}/g, c => String.fromCharCode(parseInt(c, 16))))
  .replace(/\\X\\([\dA-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));

// The STEP reader drops the name given to each use of a part, which is where KiCad and Fusion keep U1 and J2.
// This gets them from the file itself: which product uses which, in file order, and how many solids each one has.
function usesFromText(bytes) {
  const text = typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes), ent = new Map();
  const re = /#(\d+)\s*=\s*(PRODUCT(?:_DEFINITION(?:_FORMATION\w*|_SHAPE)?)?|NEXT_ASSEMBLY_USAGE_OCCURRENCE|SHAPE_DEFINITION_REPRESENTATION|SHAPE_REPRESENTATION_RELATIONSHIP|(?:ADVANCED_BREP_|FACETED_BREP_)?SHAPE_REPRESENTATION|MANIFOLD_SOLID_BREP|BREP_WITH_VOIDS|FACETED_BREP)\s*\(((?:'(?:[^']|'')*'|[^';])*)\)\s*;/g;
  for (let m; (m = re.exec(text));) {
    const strings = [], refs = m[3].replace(/'((?:[^']|'')*)'/g, (_, s) => (strings.push(unescape(s)), '')).match(/#\d+/g) || [];
    ent.set(m[1], { type: m[2], strings, refs: refs.map(r => r.slice(1)) });
  }
  const product = id => { const f = ent.get(ent.get(id)?.refs[0]), p = f && ent.get(f.refs[0]); return p ? p.strings[1] || p.strings[0] || '' : ''; };
  const uses = new Map(), used = new Set(), shapes = new Map(), linked = new Map();
  const add = (map, k, v) => map.has(k) ? map.get(k).push(v) : map.set(k, [v]);
  for (const { type, strings, refs } of ent.values()) {
    if (type === 'NEXT_ASSEMBLY_USAGE_OCCURRENCE') {
      const name = product(refs[1]);
      let ref = (strings[1] || '').trim();
      const rest = name && ref.startsWith(name) ? ref.slice(name.length) : null;
      if (rest?.startsWith(':')) ref = rest.slice(1);                       // Fusion writes "0805:C6", or "Lid:1" for a plain copy
      if (DULL.test(ref) || rest === '' || /^[\s<_.(-][\s<>_.()\d-]*$/.test(rest) || ref.includes('\uFFFD')) ref = '';
      add(uses, refs[0], { id: refs[1], name, ref }); used.add(refs[1]);
    } else if (type === 'SHAPE_DEFINITION_REPRESENTATION') {
      const d = ent.get(refs[0]); if (d) add(shapes, d.refs[0], refs[1]);
    } else if (type === 'SHAPE_REPRESENTATION_RELATIONSHIP') { add(linked, refs[0], refs[1]); add(linked, refs[1], refs[0]); }
  }
  const solids = (id, depth = 0) => {
    const reps = new Set((shapes.get(id) || []).flatMap(r => [r, ...(linked.get(r) || [])]));
    const own = [...reps].flatMap(r => ent.get(r)?.refs || []).filter(r => SOLID.test(ent.get(r)?.type)).length;
    return depth > 20 ? own : (uses.get(id) || []).reduce((n, u) => n + solids(u.id, depth + 1), own);
  };
  return { uses, solids, tops: [...uses.keys()].filter(id => !used.has(id)).map(id => ({ id, name: product(id) })) };
}

const key = n => (n.name || '').replace(/\s/g, '');

// Copies the reader's tree and puts the names from the file on it.
function named(node, id, file) {
  const list = file?.uses.get(id) || [], kids = node.children || [];
  const out = { name: node.name || '', ref: '', meshes: node.meshes || [], children: [] };
  if (!kids.length && list.length > 1) {       // the reader sometimes flattens a whole board into loose solids
    const counts = list.map(u => file.solids(u.id));
    if (counts.reduce((a, b) => a + b, 0) === out.meshes.length) {
      let at = 0;
      out.children = list.map((u, i) => ({ name: u.name, ref: u.ref, meshes: out.meshes.slice(at, at += counts[i]), children: [] }));
      out.split = true;
    }
    return out;
  }
  // Copies of one product come in the same order in both, so the nth copy here is the nth use there.
  const byName = items => items.reduce((map, n) => { const k = key(n); return map.has(k) ? map.get(k).push(n) : map.set(k, [n]), map; }, new Map());
  const there = byName(list), here = byName(kids), at = new Map();
  out.children = kids.map(kid => {
    const k = key(kid), found = there.get(k) || [], i = at.get(k) || 0;
    at.set(k, i + 1);
    const use = found.length === here.get(k).length ? found[i] : null;
    return Object.assign(named(kid, use?.id, file), { ref: use?.ref || '' });
  });
  return out;
}

const tidy = s => {
  const n = s.replace(/[\r\n]/g, '').replace(/^_autosave-/, '').replace(/^([^~]+)~.*$/, '$1').trim();   // EasyEDA: "U2~SOT-23~model~x7Yq"
  return DULL.test(n) ? '' : n;
};

// On a closed surface the areas facing each way cancel out. On an open one they don't.
function closed({ positions: p, indices: t }) {
  let x = 0, y = 0, z = 0, sum = 0;
  for (let i = 0; i < t.length; i += 3) {
    const a = t[i] * 3, b = t[i+1] * 3, c = t[i+2] * 3;
    const ux = p[b] - p[a], uy = p[b+1] - p[a+1], uz = p[b+2] - p[a+2], vx = p[c] - p[a], vy = p[c+1] - p[a+1], vz = p[c+2] - p[a+2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    x += nx; y += ny; z += nz; sum += Math.hypot(nx, ny, nz);
  }
  return Math.hypot(x, y, z) < 0.005 * sum;
}

// bytes is the STEP file itself (ArrayBuffer, Uint8Array or text). Without it, KiCad and Fusion parts show footprint names, not U1 or J2.
export function partsFromStep(result, fallback, bytes) {
  const all = result.meshes.map(m => ({
    positions: Float32Array.from(m.attributes.position.array),
    normals: m.attributes.normal ? Float32Array.from(m.attributes.normal.array) : null,
    indices: Uint32Array.from(m.index.array), color: m.color || null, name: m.name || '',
  }));
  if (!all.some(closed)) throw new Error('This STEP file has only surfaces, with no solid bodies to check. In your CAD program, turn the surfaces into a solid and export it again.');
  let file = null;
  try { if (bytes) file = usesFromText(bytes); } catch { /* the names are a bonus: carry on without them */ }
  const root = result.root, heads = root.children || [];
  const top = (h, i) => { const t = file?.tops || [], same = t.filter(x => key(x) === key(h)); return (same.length === 1 ? same[0] : heads.length === t.length ? t[i] : null)?.id; };
  const collect = n => n.split ? n.meshes : [...n.meshes, ...n.children.flatMap(collect)];
  const names = n => [n.ref, n.name, ...n.children.flatMap(names)];
  const title = n => [...names(n), ...collect(n).map(i => all[i].name)].map(tidy).find(Boolean) || '';

  let node = { name: '', ref: '', meshes: root.meshes || [], children: heads.map((h, i) => named(h, top(h, i), file)) };
  while (!(node.meshes.length && !node.split) && node.children.length === 1) node = node.children[0];      // step past wrappers that hold a single thing
  // A board inside a bigger assembly is opened up, so its parts are still listed one by one.
  const open = n => !REF.test(tidy(n.ref) || tidy(n.name)) && n.children.filter(c => REF.test(title(c))).length > n.children.length / 2 ? n.children.flatMap(open) : [n];
  const loose = node.split ? [] : node.meshes.length === 1 && !node.children.length ? [node] : node.meshes.map(i => ({ name: all[i].name, ref: '', meshes: [i], children: [] }));
  let groups = [...loose, ...node.children.flatMap(open)].filter(g => collect(g).length);

  // Copper, silkscreen and mask are thinner than a check can use, and often not solid. The bare board stands in for them.
  const boards = groups.filter(g => /.[ _]PCB$/.test(g.name)), base = boards.length === 1 ? boards[0].name.replace(/[ _]PCB$/, '') : null;
  if (base !== null && groups.length > 1) boards[0].ref ||= 'Board';
  if (base !== null || groups.some(g => tidy(g.name) === 'Board'))
    groups = groups.filter(g => !(LAYER.test(g.name) || (base !== null && g.name.startsWith(base + '_') && /_(copper|track|zone|pad|via|silkscreen|soldermask)$/.test(g.name))));

  const seen = new Map();
  return groups.map((g, i) => {
    let name = title(g) || (groups.length === 1 ? fallback : `Part ${i + 1}`);
    const k = (seen.get(name) || 0) + 1; seen.set(name, k);
    if (k > 1) name += ` (${k})`;
    const kind = [...new Set([...names(g), ...collect(g).map(id => all[id].name)].filter(Boolean))].join(' ').slice(0, 400);   // every name it goes by: "J1" alone does not say it is a USB socket
    return { name, kind, meshes: collect(g).map(id => all[id]) };
  });
}

// Names of parts that sit clear of the board itself, such as spares parked beside it in the design. Only when the file names its bare board.
export function offBoard(parts) {
  const board = parts.find(p => p.name === 'Board');
  if (!board || parts.length < 3) return [];
  const box = p => {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const m of p.meshes) for (let i = 0; i < m.positions.length; i++) { const k = i % 3, v = m.positions[i]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
    return { lo, hi };
  };
  const b = box(board), size = b.hi.map((v, k) => v - b.lo[k]), thin = size.indexOf(Math.min(...size)), gap = 2;
  return parts.filter(p => p !== board && [0, 1, 2].some(k => { if (k === thin) return false; const q = box(p); return q.lo[k] > b.hi[k] + gap || q.hi[k] < b.lo[k] - gap; })).map(p => p.name);
}

const stlCount = b => b.byteLength >= 84 ? new DataView(b).getUint32(80, true) : 0;
const isBinaryStl = b => { const n = stlCount(b), end = 84 + n * 50; return n > 0 && b.byteLength >= end && end + 512 > b.byteLength; };

// Leave scale out to have the size checked. An error about units carries the scale to try next in err.scale.
export function partsFromStl(buffer, name, scale) {
  const by = scale ?? 1;
  let pos;
  if (!buffer.byteLength) throw new Error('This file is empty. Export it or download it again.');
  if (isBinaryStl(buffer)) {
    const view = new DataView(buffer), n = stlCount(buffer);
    pos = new Float32Array(n * 9);
    for (let i = 0, o = 84, j = 0; i < n; i++, o += 50)
      for (let k = 0; k < 9; k++) pos[j++] = view.getFloat32(o + 12 + k * 4, true) * by;
  } else {
    const text = new TextDecoder().decode(buffer), out = [];
    const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/gi;
    for (let m; (m = re.exec(text));) out.push(m[1] * by, m[2] * by, m[3] * by);
    pos = new Float32Array(out);
  }
  if (!pos.length || pos.length % 9 || !pos.every(Number.isFinite)) throw new Error('This STL file is damaged or cut short. Export it or download it again.');
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i++) { const k = i % 3; if (pos[i] < lo[k]) lo[k] = pos[i]; if (pos[i] > hi[k]) hi[k] = pos[i]; }
  const size = Math.max(...hi.map((v, k) => v - lo[k]));
  if (scale === undefined && size < 10) {
    const unit = size < 0.5 ? 'metres' : 'inches';
    throw Object.assign(new Error(`This STL is only ${+size.toPrecision(2)} mm across. STL files don't store units, so it was probably saved in ${unit}. Read it as ${unit} below, or export it again in millimetres.`), { scale: unit === 'metres' ? 1000 : 25.4 });
  }
  const mesh = { positions: pos, normals: null, indices: new Uint32Array(pos.length / 3).map((_, i) => i), color: null };
  if (!closed(mesh)) throw new Error('This STL is an open surface, not a solid, so there is no inside to check. Close the gaps in your CAD program and export it again.');
  return [{ name, meshes: [mesh] }];
}

// What to say for files that can't be checked: which program made them and where its STEP export is.
const STEP_OR_STL = 'Export a STEP or STL file from the program that made it, and add that.';
const HOW = [
  [['kicad_pcb'], 'KiCad board files have no part shapes inside. In KiCad, open the board in the PCB Editor, use File > Export > STEP and add that file.'],
  [['kicad_pro', 'kicad_sch', 'sch', 'schdoc'], 'This is a project or schematic file, with no 3D shapes inside. Open the board in your board program, export it as STEP, and add that file.'],
  [['zip'], 'Unzip this first, then add the STEP or STL file inside. Gerber zips have no part heights, so they can\'t be checked.'],
  [['stpz', 'stepz', 'gz', '7z', 'rar'], 'This is a compressed file. Unzip it first, then add the STEP or STL file inside.'],
  [['gbr', 'gtl', 'gbl', 'gto', 'gbo', 'gts', 'gbs', 'gko', 'gm1', 'drl', 'xln'], 'Gerber files are flat, so there are no part heights to check. Export a STEP file from your board program instead.'],
  [['pcbdoc'], 'Altium board files can\'t be read here. In Altium, use File > Export > STEP 3D and add that file.'],
  [['epro', 'eprj', 'epro2'], 'EasyEDA project files can\'t be read here. In EasyEDA, open the board, use Export > 3D File, choose STEP and Assembly, and add that file.'],
  [['brd'], 'Board design files can\'t be read here. Export a STEP (3D) file from your board program and add that.'],
  [['f3d', 'f3z'], 'Fusion design files can\'t be read here. In Fusion, use File > Export, choose STEP as the type, and add that file.'],
  [['sldprt', 'sldasm'], 'SolidWorks files can\'t be read here. In SolidWorks, use File > Save As, choose STEP as the type, and add that file.'],
  [['fcstd'], 'FreeCAD files can\'t be read here. In FreeCAD, select the part, use File > Export, choose STEP, and add that file.'],
  [['scad'], 'OpenSCAD files are programs, not shapes. In OpenSCAD, render with F6, use File > Export > Export as STL, and add that file.'],
  [['ipt', 'iam'], 'Inventor files can\'t be read here. In Inventor, use File > Export > CAD Format, choose STEP, and add that file.'],
  [['3mf'], '3MF files don\'t work here yet. In your CAD program or slicer, export the model as STL or STEP and add that file.'],
  [['obj', 'glb', 'gltf', 'ply', 'dae', 'fbx', 'blend', 'skp'], 'This kind of 3D file doesn\'t work here yet. ' + STEP_OR_STL],
  [['wrl', 'vrml'], 'VRML files are for pictures and have no solid bodies. If it came from KiCad, use File > Export > STEP instead.'],
  [['igs', 'iges'], 'IGES files hold surfaces, not solid bodies. Export the model as STEP instead.'],
  [['x_t', 'x_b', 'sat', 'sab', 'jt', 'catpart', 'catproduct', 'prt', 'asm', '3dm', 'dwg'], 'This CAD file type can\'t be read here. ' + STEP_OR_STL],
  [['dxf', 'svg', 'pdf', 'png', 'jpg', 'jpeg'], 'This is a flat drawing or picture, so there are no heights to check. ' + STEP_OR_STL],
  [['gcode', 'bgcode'], 'This is a sliced print file, not the model. Add the STL or STEP file it was sliced from.'],
];

// Give it the file's ArrayBuffer too and it also looks inside, to catch empty, cut-off and wrongly named files.
export function kindOf(name, buffer) {
  const ext = name.toLowerCase().split('.').pop();
  const kind = ext === 'step' || ext === 'stp' ? 'step' : ext === 'stl' ? 'stl' : null;
  if (kind) return buffer ? look(kind, buffer, ext) : kind;
  const how = HOW.find(h => h[0].includes(ext));
  if (how) throw new Error(how[1]);
  throw new Error('Use a STEP (.step, .stp) or STL file.');
}

function look(kind, buffer, ext) {
  const part = (a, b) => new TextDecoder().decode(new Uint8Array(buffer).subarray(a, b)), n = buffer.byteLength;
  if (!n) throw new Error('This file is empty. Export it or download it again.');
  const head = part(0, 2048);
  if (/^\s*ISO-10303-21/.test(head) || (kind === 'step' && head.includes('ISO-10303-21;'))) {
    if (!part(Math.max(0, n - 4096), n).includes('END-ISO-10303-21')) throw new Error('This STEP file is cut short, so parts would be missing. Export it or download it again.');
    return 'step';
  }
  if (/^\s*solid[\s\S]*facet/i.test(head) || isBinaryStl(buffer)) return 'stl';
  if (/^\s*<(!doctype|html)/i.test(head)) throw new Error(`This is a saved web page, not a .${ext} file. If it came from GitHub, open the file there and use Download raw file.`);
  if (head.startsWith('version https://git-lfs')) throw new Error('This is a placeholder that GitHub keeps for large files, not the model. Open the file on GitHub and use Download raw file.');
  if (head.startsWith('PK')) throw new Error(`This is a zip file named .${ext}. Unzip it, then add the STEP or STL file inside.`);
  if (new Uint8Array(buffer)[0] === 0x1f && new Uint8Array(buffer)[1] === 0x8b) throw new Error(`This is a compressed file named .${ext}. Unzip it first, then add the STEP or STL file inside.`);
  if (kind === 'step') throw new Error(`This file is named .${ext}, but it isn't a STEP file inside. Export it again as STEP.`);
  return 'stl';                                // partsFromStl says what is wrong with it
}
