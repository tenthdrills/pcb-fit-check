// Holds both models and answers "where does it go?" and "what clashes?" off the main thread.
import Module from './vendor/manifold.js';
import { prepare, dispose, check, checkPlugs } from './engine.js';
import { lineUp } from './lineup.js';
const ready = Module({ locateFile: f => new URL('./vendor/' + f, import.meta.url).href }).then(M => (M.setup(), M));
const solids = { board: [], case: [] }, shapes = { board: [], case: [] };
onmessage = async e => {
  const { id, op, side, parts, matrix, opts } = e.data;
  try {
    const M = await ready;
    let result = null;
    if (op === 'load') {
      dispose(solids[side]); solids[side] = [];
      shapes[side] = parts;
      solids[side] = prepare(M, parts, side === 'board');
    } else if (op === 'lineup') result = lineUp(shapes.board, shapes.case);
    else {
      result = check(M, solids.board, solids.case, matrix, opts);
      result.plugs = checkPlugs(M, solids.board, solids.case, matrix, opts.plugs);
    }
    postMessage({ id, result });
  } catch (err) { postMessage({ id, error: err.message || String(err) }); }
};
