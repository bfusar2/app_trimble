const V = new URL(import.meta.url).search;
const dependencies = Promise.all([
  import(`./ifc.js${V}`), import(`./section.js${V}`),
]);
let model;

function packPolylines(lines, transfer) {
  let totalPoints = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.text || l.point || l.circle || l.hatch) return lines;
    totalPoints += l.points.length;
  }
  const coords = new Float64Array(totalPoints * 2);
  const offsets = new Uint32Array(lines.length + 1);
  const closed = new Uint8Array(lines.length);
  let p = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    offsets[i] = p;
    closed[i] = l.closed ? 1 : 0;
    const pts = l.points;
    for (let j = 0; j < pts.length; j++) {
      coords[2 * p] = pts[j][0];
      coords[2 * p + 1] = pts[j][1];
      p++;
    }
  }
  offsets[lines.length] = p;
  transfer.push(coords.buffer, offsets.buffer, closed.buffer);
  return { packed: true, count: lines.length, coords, offsets, closed };
}

self.onmessage = async ({ data: { id, method, args } }) => {
  try {
    const [{ openIfc, sampleBoxes, cutModel }, { chainSegments }] = await dependencies;
    const emitProgress = (info) => self.postMessage({ type: "progress", ...info });
    let result;
    const transfer = [];
    if (method === "open") {
      model = await openIfc(args[0]);
      result = true;
    } else if (method === "sampleBoxes") {
      result = sampleBoxes(model, args[0], { onProgress: emitProgress });
    } else if (method === "cut") {
      const [plane, options] = args;
      const cut = cutModel(model, plane, { ...options, onProgress: emitProgress });
      const layers = new Map();
      const tolerance = .0005 * options.scale;
      emitProgress({ phase: "chain", types: cut.segmentsByType.size + cut.viewSegmentsByType.size + cut.hiddenSegmentsByType.size });
      for (const [type, segments] of cut.segmentsByType) {
        layers.set(type, packPolylines(chainSegments(segments, tolerance), transfer));
        cut.segmentsByType.delete(type);
      }
      for (const [type, segments] of cut.viewSegmentsByType) {
        layers.set(`${type}_VISTA`, packPolylines(chainSegments(segments, tolerance), transfer));
        cut.viewSegmentsByType.delete(type);
      }
      for (const [type, segments] of cut.hiddenSegmentsByType) {
        layers.set(`${type}_OCULTA`, packPolylines(chainSegments(segments, tolerance), transfer));
        cut.hiddenSegmentsByType.delete(type);
      }
      if (cut.gridLines.length) layers.set("EIXOS", packPolylines(cut.gridLines, transfer));
      if (cut.hatchLines.length) layers.set("HACHURA", packPolylines(cut.hatchLines, transfer));
      else if (cut.hatchPieces.length) layers.set("HACHURA", cut.hatchPieces);
      result = {
        layers, elementCount: cut.elementCount,
        sectionElementCount: cut.sectionElementCount, viewElementCount: cut.viewElementCount,
      };
    } else throw new Error("Operação IFC desconhecida.");
    self.postMessage({ id, result }, transfer);
  } catch (error) {
    self.postMessage({ id, error: {
      message: error.message || String(error), stack: error.stack, ifcContext: error.ifcContext,
    } });
  }
};
