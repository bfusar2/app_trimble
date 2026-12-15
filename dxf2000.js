// Escritor DXF 2000 (AC1015): necessário para a entidade HATCH (hachura nativa do CAD).
// Reaproveita a estrutura que o ezdxf escreve e o AutoCAD abre (dxf2000-template.js); aqui entram
// só os tipos de linha, as camadas e as entidades. O arquivo é gerado em blocos, como o R12.

const V = new URL(import.meta.url).search;
const { HEAD, MIDDLE, TAIL } = await import(`./dxf2000-template.js${V}`);

const crlf = (s) => s.replace(/\n/g, "\r\n");
const MODEL_SPACE = "17"; // BLOCK_RECORD *Model_Space do modelo
const CHUNK_CHARS = 64 * 1024;

// Padrão ANSI31 do AutoCAD: linhas a 45° com 3,175 unidades de distância (escala 1).
const ANSI31_SPACING = 3.175;
const precise = (x) => String(Math.round(x * 1e8) / 1e8);

// Texto do DXF 2000 é gravado em ANSI_1252: o que passa disso vira \U+XXXX, que o CAD lê como Unicode.
const escapeText = (s) => String(s).replace(/[\r\n]+/g, " ")
  .replace(/[^\x20-\x7e]/g, (c) => `\\U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`);

/**
 * ordered: [[nomeCamada, dados]] já na ordem de desenho; ctx traz os auxiliares de dxf.js.
 * hatchStep: distância entre as linhas da hachura, na unidade do desenho.
 */
export function* generateDxf2000Chunks(ordered, ctx) {
  const { units, onEntity, forEachLayerPart, safeLayer, layerColor, isOcult, extents, entityCount, num, hatchStep } = ctx;
  let chunk = "";
  const g = (code, value) => { chunk += `${code}\r\n${value}\r\n`; };

  // Camadas e tipos de linha primeiro: os handles deles vêm antes dos das entidades.
  const names = ordered.map(([name]) => safeLayer(name));
  let handle = 0x100;
  const nextHandle = () => (handle++).toString(16).toUpperCase();
  const entityStart = 0x100 + names.length + 16;
  const seed = (entityStart + entityCount + 16).toString(16).toUpperCase();

  const head = crlf(HEAD)
    .replace("@@EXTMIN10@@", num(extents.minX)).replace("@@EXTMIN20@@", num(extents.minY))
    .replace("@@EXTMAX10@@", num(extents.maxX)).replace("@@EXTMAX20@@", num(extents.maxY))
    // Vista inicial centrada na extensão, com folga de 10% (41 = 1,34 é a proporção da vista).
    .replace("@@VIEWCTR12@@", num((extents.minX + extents.maxX) / 2))
    .replace("@@VIEWCTR22@@", num((extents.minY + extents.maxY) / 2))
    .replace("@@VIEWHEIGHT@@", num(1.1 * Math.max(extents.maxY - extents.minY, (extents.maxX - extents.minX) / 1.34) || 1))
    .replace("@@HANDSEED@@", seed).replace("@@INSUNITS@@", units === "m" ? 6 : 4);
  chunk += head;

  const unit = units === "m" ? 0.001 : 1;
  const ltypeRecord = (name, handleValue, desc, pattern = null) => {
    g(0, "LTYPE"); g(5, handleValue); g(330, 2); g(100, "AcDbSymbolTableRecord"); g(100, "AcDbLinetypeTableRecord");
    g(2, name); g(70, 0); g(3, desc); g(72, 65);
    if (!pattern) { g(73, 0); g(40, 0); return; }
    g(73, pattern.length); g(40, num(pattern.reduce((sum, v) => sum + Math.abs(v), 0)));
    for (const v of pattern) { g(49, num(v)); g(74, 0); }
  };
  g(0, "TABLE"); g(2, "LTYPE"); g(5, 2); g(330, 0); g(100, "AcDbSymbolTable"); g(70, 4);
  ltypeRecord("ByBlock", "24", ""); ltypeRecord("ByLayer", "25", ""); ltypeRecord("Continuous", "26", "Solid line");
  // Traço de 200 mm e vão de 100 mm no desenho (2 mm e 1 mm no papel em 1:100).
  ltypeRecord("HIDDEN", nextHandle(), "Hidden __ __ __", [200 * unit, -100 * unit]);
  g(0, "ENDTAB");

  g(0, "TABLE"); g(2, "LAYER"); g(5, 1); g(330, 0); g(100, "AcDbSymbolTable"); g(70, names.length + 1);
  const layerRecord = (name, color, linetype) => {
    g(0, "LAYER"); g(5, nextHandle()); g(330, 1); g(100, "AcDbSymbolTableRecord"); g(100, "AcDbLayerTableRecord");
    g(2, name); g(70, 0); g(62, color); g(6, linetype); g(370, -3); g(390, 13);
  };
  layerRecord("0", 7, "Continuous");
  names.forEach((name, i) => layerRecord(name, layerColor(name, i), isOcult(name) ? "HIDDEN" : "Continuous"));
  g(0, "ENDTAB");
  chunk += crlf(MIDDLE);
  g(0, "SECTION"); g(2, "ENTITIES");

  handle = entityStart;
  const common = (type, layer) => {
    g(0, type); g(5, nextHandle()); g(330, MODEL_SPACE); g(100, "AcDbEntity"); g(8, layer);
  };
  const lwpolyline = (layer, count, closed, plinegen, xy) => {
    common("LWPOLYLINE", layer); g(100, "AcDbPolyline"); g(90, count); g(70, (closed ? 1 : 0) | plinegen);
    for (let i = 0; i < count; i++) { const [x, y] = xy(i); g(10, num(x)); g(20, num(y)); }
  };
  const line = (layer, x1, y1, x2, y2) => {
    common("LINE", layer); g(100, "AcDbLine");
    g(10, num(x1)); g(20, num(y1)); g(30, 0); g(11, num(x2)); g(21, num(y2)); g(31, 0);
  };
  const hatchEntity = (layer, paths) => {
    const valid = paths.filter((p) => p.points.length >= 3);
    if (!valid.length) return;
    common("HATCH", layer); g(100, "AcDbHatch");
    g(10, 0); g(20, 0); g(30, 0); g(210, 0); g(220, 0); g(230, 1);
    g(2, "ANSI31"); g(70, 0); g(71, 0); g(91, valid.length);
    for (const path of valid) {
      g(92, path.outer ? 3 : 2); g(72, 0); g(73, 1); g(93, path.points.length);
      for (const [x, y] of path.points) { g(10, num(x)); g(20, num(y)); }
      g(97, 0);
    }
    // Estilo 0 (normal): vazios e ilhas alternam, como a regra par/ímpar usada nas linhas.
    const scale = hatchStep / ANSI31_SPACING, d = ANSI31_SPACING * Math.SQRT1_2 * scale;
    g(75, 0); g(76, 1); g(52, 0); g(41, precise(scale)); g(77, 0);
    g(78, 1); g(53, 45); g(43, 0); g(44, 0); g(45, precise(-d)); g(46, precise(d)); g(79, 0);
    g(98, 0);
  };

  for (const [rawName, layerData] of ordered) {
    const layer = safeLayer(rawName);
    const plinegen = isOcult(rawName) ? 128 : 0; // tracejado contínuo pelos vértices
    const parts = [];
    forEachLayerPart(layerData, (part) => parts.push(part));
    for (const part of parts) {
      if (part.packed) {
        const { count, coords, offsets, closed } = part;
        for (let i = 0; i < count; i++) {
          const start = offsets[i], len = offsets[i + 1] - start;
          onEntity?.();
          if (len === 2 && !closed[i]) line(layer, coords[2 * start], coords[2 * start + 1], coords[2 * start + 2], coords[2 * start + 3]);
          else if (len >= 2) lwpolyline(layer, len, closed[i], plinegen, (k) => [coords[2 * (start + k)], coords[2 * (start + k) + 1]]);
          if (chunk.length >= CHUNK_CHARS) { yield chunk; chunk = ""; }
        }
      } else {
        for (const { points, closed, text, height, point, circle, hatch } of part) {
          onEntity?.();
          if (hatch) hatchEntity(layer, hatch);
          else if (text) {
            common("TEXT", layer); g(100, "AcDbText");
            g(10, num(points[0][0])); g(20, num(points[0][1])); g(30, 0); g(40, num(height)); g(1, escapeText(text)); g(100, "AcDbText");
          } else if (point) {
            common("POINT", layer); g(100, "AcDbPoint"); g(10, num(points[0][0])); g(20, num(points[0][1])); g(30, 0);
          } else if (circle) {
            common("CIRCLE", layer); g(100, "AcDbCircle");
            g(10, num(points[0][0])); g(20, num(points[0][1])); g(30, 0); g(40, num(circle));
          } else if (points.length === 2 && !closed) line(layer, points[0][0], points[0][1], points[1][0], points[1][1]);
          else if (points.length >= 2) lwpolyline(layer, points.length, closed, plinegen, (k) => points[k]);
          if (chunk.length >= CHUNK_CHARS) { yield chunk; chunk = ""; }
        }
      }
    }
  }
  g(0, "ENDSEC");
  chunk += crlf(TAIL);
  yield chunk;
}
