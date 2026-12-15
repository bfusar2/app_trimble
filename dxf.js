// Gerador DXF — abre em AutoCAD, BricsCAD, ZWCAD, LibreCAD, QCAD etc.
// No AutoCAD: abrir o .dxf e "Salvar como" .dwg.
// Formato R12 (ASCII) por padrão; com hachura nativa (itens { hatch: [...] }) sai em DXF 2000,
// o primeiro que tem a entidade HATCH (dxf2000.js).

const V = new URL(import.meta.url).search;
const { generateDxf2000Chunks } = await import(`./dxf2000.js${V}`);

// Cores ACI por tipo de elemento; o resto recebe cores de uma lista fixa.
const KNOWN_COLORS = {
  IFCWALL: 1, IFCWALLSTANDARDCASE: 1, IFCCURTAINWALL: 1,
  IFCSLAB: 3, IFCROOF: 3,
  IFCCOLUMN: 5, IFCBEAM: 6, IFCMEMBER: 6, IFCPLATE: 6,
  IFCFOOTING: 8, IFCPILE: 8,
  IFCDOOR: 2, IFCWINDOW: 4,
  IFCSTAIR: 30, IFCSTAIRFLIGHT: 30, IFCRAILING: 40,
  PONTOS: 210, PONTOS_COORD: 210, // pontos marcados no Trimble (magenta)
};
const FALLBACK = [10, 50, 90, 130, 170, 210, 250, 20, 60, 100, 140, 180, 220];

// Camadas da vista em profundidade: _VISTA (linhas visíveis) e _OCULTA (atrás de outras peças, tracejada).
const isOcult = (name) => name.toUpperCase().endsWith("_OCULTA");
const isView = (name) => name.toUpperCase().endsWith("_VISTA");
// Quanto menor, mais cedo no arquivo e mais ao fundo no CAD: oculta, vista, corte.
const drawRank = (name) => (isOcult(name) ? 0 : isView(name) ? 1 : 2);
// No DXF 2000 a hachura nativa (HATCH) fica atrás das linhas de vista e de corte; o R12 não muda.
const drawRank2000 = (name) => (name.toUpperCase() === "HACHURA" ? 1.5 : drawRank(name));

const safeLayer = (name) => String(name).replace(/[<>/\\":;?*|=,]/g, "_").slice(0, 255) || "0";
const CHUNK_CHARS = 64 * 1024;

function forEachLayerPart(layerData, fn) {
  if (Array.isArray(layerData)) {
    fn(layerData);
  } else if (layerData?.packed) {
    fn(layerData);
  } else if (layerData?.chunks) {
    for (const part of layerData.chunks) forEachLayerPart(part, fn);
  }
}

export function countLayerItems(layerData) {
  let count = 0;
  forEachLayerPart(layerData, (part) => {
    count += part.packed ? part.count : part.length;
  });
  return count;
}

const layerColor = (name, index) => {
  const base = name.toUpperCase();
  return base.endsWith("_VISTA") || base.endsWith("_OCULTA") ? 8 : KNOWN_COLORS[base] ?? FALLBACK[index % FALLBACK.length];
};

function countEntities(layers) {
  let total = 0;
  for (const layerData of layers.values()) total += countLayerItems(layerData);
  return total;
}

/**
 * layers: Map<nomeCamada, itens | camadaEmpacotada | { chunks: [...] }>
 * Itens especiais: { points: [[x,y]], text, height } → TEXT; { points: [[x,y]], point: true } → POINT;
 * { points: [[x,y]], circle: raio } → CIRCLE.
 * units: "mm" | "m"
 */
export function buildDxf(layers, options = {}) {
  const parts = [];
  for (const part of generateDxfChunks(layers, options)) parts.push(part);
  return parts.join("");
}

/** Gera o arquivo em blocos sem montar uma string única com todo o DXF. */
export function buildDxfBlob(layers, options = {}) {
  const parts = [];
  for (const part of generateDxfChunks(layers, options)) parts.push(new Blob([part]));
  return new Blob(parts, { type: "application/dxf" });
}

/** Versão assíncrona que cede o event loop periodicamente para não travar a interface. */
export async function buildDxfBlobAsync(layers, { units = "mm", signal = null, onProgress = null, version = "auto" } = {}) {
  signal?.throwIfAborted();
  const parts = [];
  const total = countEntities(layers);
  let done = 0;
  let lastYield = Date.now();
  for (const part of generateDxfChunks(layers, { units, version, onEntity: () => { done++; } })) {
    signal?.throwIfAborted();
    parts.push(new Blob([part]));
    if (Date.now() - lastYield >= 50) {
      onProgress?.(done, total);
      await new Promise((r) => setTimeout(r, 0));
      lastYield = Date.now();
    }
  }
  signal?.throwIfAborted();
  onProgress?.(total, total);
  return new Blob(parts, { type: "application/dxf" });
}

/** "auto": DXF 2000 só se houver hachura nativa; "r12" ou "r2000" forçam o formato. */
function* generateDxfChunks(layers, { units = "mm", onEntity = null, version = "auto" } = {}) {
  const num = (x) => (Math.round(x * 1e4) / 1e4).toString();
  let chunk = "";
  const g = (code, value) => {
    chunk += `${code}\r\n${value}\r\n`;
  };

  // Extensão do desenho (ajuda o CAD a dar zoom no lugar certo)
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let hasHatch = false;
  for (const layerData of layers.values()) {
    forEachLayerPart(layerData, (part) => {
      if (part.packed) {
        const { coords, offsets, count } = part;
        const limit = (offsets[count] || 0) * 2;
        for (let i = 0; i < limit; i += 2) {
          const x = coords[i], y = coords[i + 1];
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      } else {
        for (const l of part) {
          if (l.hatch) hasHatch = true;
          for (const [x, y] of l.hatch ? l.hatch.flatMap((p) => p.points) : l.points) {
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
          }
        }
      }
    });
  }
  if (!isFinite(minX)) minX = minY = maxX = maxY = 0;

  if (version === "r2000" || (version === "auto" && hasHatch)) {
    // Camadas _OCULTA e _VISTA primeiro: o corte (colorido) fica por cima das linhas de vista.
    const ordered = [...layers].sort((a, b) => drawRank2000(a[0]) - drawRank2000(b[0]));
    yield* generateDxf2000Chunks(ordered, {
      units, onEntity, forEachLayerPart, safeLayer, layerColor, isOcult,
      extents: { minX, minY, maxX, maxY }, entityCount: countEntities(layers),
      num, hatchStep: (units === "m" ? 0.1 : 100),
    });
    return;
  }

  // HEADER
  g(0, "SECTION"); g(2, "HEADER");
  g(9, "$ACADVER"); g(1, "AC1009");
  g(9, "$INSUNITS"); g(70, units === "m" ? 6 : 4);
  g(9, "$EXTMIN"); g(10, num(minX)); g(20, num(minY)); g(30, 0);
  g(9, "$EXTMAX"); g(10, num(maxX)); g(20, num(maxY)); g(30, 0);
  g(0, "ENDSEC");

  // TABLES (camadas)
  const names = [...layers.keys()].map(safeLayer);
  g(0, "SECTION"); g(2, "TABLES");
  // Tracejado de desenho técnico para linhas ocultas: traço de 200 mm e vão de 100 mm no desenho
  // (0,2 m e 0,1 m com DXF em metros), ou seja, 2 mm e 1 mm no papel em escala 1:100.
  const unit = units === "m" ? 0.001 : 1;
  g(0, "TABLE"); g(2, "LTYPE"); g(70, 2);
  g(0, "LTYPE"); g(2, "CONTINUOUS"); g(70, 0); g(3, "Solid line"); g(72, 65); g(73, 0); g(40, 0);
  g(0, "LTYPE"); g(2, "HIDDEN"); g(70, 0); g(3, "Hidden __ __ __"); g(72, 65); g(73, 2);
  g(40, num(300 * unit)); g(49, num(200 * unit)); g(49, num(-100 * unit));
  g(0, "ENDTAB");
  g(0, "TABLE"); g(2, "LAYER"); g(70, names.length + 1);
  const layerDef = (name, color) => {
    g(0, "LAYER"); g(2, name); g(70, 0); g(62, color); g(6, isOcult(name) ? "HIDDEN" : "CONTINUOUS");
  };
  layerDef("0", 7);
  names.forEach((name, i) => layerDef(name, layerColor(name, i)));
  g(0, "ENDTAB");
  g(0, "ENDSEC");

  // ENTITIES
  g(0, "SECTION"); g(2, "ENTITIES");
  // Camadas _OCULTA e _VISTA primeiro: o CAD desenha na ordem do arquivo, então o corte
  // (colorido) fica por cima das linhas de vista (cinza) que coincidem com ele.
  const ordered = [...layers].sort((a, b) => drawRank(a[0]) - drawRank(b[0]));

  for (const [rawName, layerData] of ordered) {
    const layer = safeLayer(rawName);
    // Bit 128: o tracejado segue contínuo pelos vértices. Sem ele, cada trecho curto de uma
    // polilinha (círculos tesselados, por exemplo) recomeça o padrão e parece linha cheia.
    const plineGen = isOcult(rawName) ? 128 : 0;
    const parts = [];
    forEachLayerPart(layerData, (part) => parts.push(part));
    for (const part of parts) {
      if (part.packed) {
        const { count, coords, offsets, closed } = part;
        for (let i = 0; i < count; i++) {
          const start = offsets[i];
          const end = offsets[i + 1];
          const len = end - start;
          onEntity?.();
          if (len >= 2) {
            if (len === 2 && !closed[i]) {
              const b = 2 * start;
              g(0, "LINE"); g(8, layer);
              g(10, num(coords[b])); g(20, num(coords[b + 1])); g(30, 0);
              g(11, num(coords[b + 2])); g(21, num(coords[b + 3])); g(31, 0);
            } else {
              g(0, "POLYLINE"); g(8, layer); g(66, 1); g(10, 0); g(20, 0); g(30, 0); g(70, (closed[i] ? 1 : 0) | plineGen);
              for (let p = start; p < end; p++) {
                g(0, "VERTEX"); g(8, layer); g(10, num(coords[2 * p])); g(20, num(coords[2 * p + 1])); g(30, 0);
              }
              g(0, "SEQEND"); g(8, layer);
            }
          }
          if (chunk.length >= CHUNK_CHARS) { yield chunk; chunk = ""; }
        }
      } else {
        for (const { points, closed, text, height, point, circle, hatch } of part) {
          onEntity?.();
          if (hatch) continue; // hachura nativa só existe no DXF 2000
          if (text) {
            g(0, "TEXT"); g(8, layer); g(10, num(points[0][0])); g(20, num(points[0][1])); g(30, 0);
            g(40, num(height)); g(1, String(text).replace(/[\r\n]/g, " "));
          } else if (point) {
            g(0, "POINT"); g(8, layer); g(10, num(points[0][0])); g(20, num(points[0][1])); g(30, 0);
          } else if (circle) {
            g(0, "CIRCLE"); g(8, layer); g(10, num(points[0][0])); g(20, num(points[0][1])); g(30, 0); g(40, num(circle));
          } else if (points.length >= 2) {
            if (points.length === 2 && !closed) {
              g(0, "LINE"); g(8, layer);
              g(10, num(points[0][0])); g(20, num(points[0][1])); g(30, 0);
              g(11, num(points[1][0])); g(21, num(points[1][1])); g(31, 0);
            } else {
              g(0, "POLYLINE"); g(8, layer); g(66, 1); g(10, 0); g(20, 0); g(30, 0); g(70, (closed ? 1 : 0) | plineGen);
              for (const [x, y] of points) {
                g(0, "VERTEX"); g(8, layer); g(10, num(x)); g(20, num(y)); g(30, 0);
              }
              g(0, "SEQEND"); g(8, layer);
            }
          }
          if (chunk.length >= CHUNK_CHARS) { yield chunk; chunk = ""; }
        }
      }
    }
  }
  g(0, "ENDSEC");
  g(0, "EOF");
  if (chunk) yield chunk;
}
