// Linhas ocultas da vista em profundidade: node test/hidden.mjs
import { createOcclusionScene } from "../hidden.js";
import { projectMeshDepth } from "../depth.js";
import { makeSectionPlane, chainSegments } from "../section.js";
import { buildDxf } from "../dxf.js";

let failures = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "OK " : "FALHA"} ${name}${ok ? "" : " — " + detail}`);
};
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
const length = (segs) => { let l = 0; for (let i = 0; i < segs.length; i += 4) l += Math.hypot(segs[i + 2] - segs[i], segs[i + 3] - segs[i + 1]); return l; };

function box([x, y, z], [X, Y, Z]) {
  return {
    positions: new Float64Array([x,y,z, X,y,z, X,Y,z, x,Y,z, x,y,Z, X,y,Z, X,Y,Z, x,Y,Z]),
    indices: new Uint32Array([0,2,1,0,3,2,4,5,6,4,6,7,0,1,5,0,5,4,3,7,6,3,6,2,0,4,7,0,7,3,1,2,6,1,6,5]),
  };
}

// Planta: plano em z=0, normal +Z; direction -1 olha para baixo (d = -z). Unidades em metros.
const plane = makeSectionPlane([0, 0, 0], [0, 0, 1]);
const DEPTH = 6;
function run(meshes, { caps = [], scale = 1, depth = DEPTH } = {}) {
  const scene = createOcclusionScene(plane, { depth, direction: -1, scale });
  const raw = new Map();
  meshes.forEach((m, i) => {
    scene.addMesh(m.positions, m.indices);
    const out = [];
    projectMeshDepth(m.positions, m.indices, plane, { depth, direction: -1, scale, raw: true }, out);
    raw.set(`M${i}`, out);
  });
  for (const loops of caps) scene.addCap(loops);
  const { visibleByType, hiddenByType } = scene.resolve(raw);
  return { visible: visibleByType, hidden: hiddenByType };
}

// 1) projeção bruta: [u,v,d,u,v,d] e sem unir colineares
{
  const out = [];
  const n = projectMeshDepth(...Object.values(box([0, 0, -3], [2, 2, -1])), plane, { depth: DEPTH, scale: 1, raw: true }, out);
  check("Modo raw devolve seis valores por segmento", out.length === n * 6 && n > 0);
  const depths = new Set(); for (let i = 2; i < out.length; i += 3) depths.add(+out[i].toFixed(6));
  check("Modo raw traz a profundidade das pontas (topo d=1, base d=3)", depths.has(1) && depths.has(3), [...depths]);
}

// 2) peça pequena e funda sob uma laje larga: o contorno dela fica oculto
{
  const slab = box([0, 0, -2], [10, 10, -1]);       // topo em d=1
  const footing = box([3, 3, -5], [5, 5, -4]);      // topo em d=4, totalmente sob a laje
  const r = run([slab, footing]);
  check("Laje: contorno inteiro visível", near(length(r.visible.get("M0")), 40) && !r.hidden.get("M0").length);
  check("Peça sob a laje: nada visível", !r.visible.get("M1").length, length(r.visible.get("M1")));
  check("Peça sob a laje: contorno oculto (8 m = topo; base coincide)", near(length(r.hidden.get("M1")), 8, 1e-3), length(r.hidden.get("M1")));
}

// 3) cobertura parcial divide a aresta em trecho oculto e trecho visível
{
  const front = box([0, 0, -2], [4, 4, -1]);        // d=1
  const back = box([2, 1, -5], [8, 3, -4]);         // d=4, metade sob "front" (x<4)
  const r = run([front, back]);
  const hid = r.hidden.get("M1"), vis = r.visible.get("M1");
  // arestas y=1 e y=3 de x=2..8: 2..4 oculto (2 m cada), 4..8 visível (4 m cada); x=2 oculta (2 m); x=8 visível (2 m).
  // A folga de 0,5 mm na borda da peça da frente alarga o trecho oculto em ~1 mm no total.
  check("Peça parcialmente coberta: trecho oculto = 2+2+2", near(length(hid), 6, 5e-3), length(hid));
  check("Peça parcialmente coberta: trecho visível = 4+4+2", near(length(vis), 10, 5e-3), length(vis));
}

// 4) caixa isolada: a base (mesmo contorno em planta) não aparece como oculta duplicada
{
  const r = run([box([0, 0, -3], [2, 2, -1])]);
  check("Caixa isolada não gera linha oculta repetida do contorno", !r.hidden.get("M0").length, length(r.hidden.get("M0")));
  check("Caixa isolada: contorno visível", near(length(r.visible.get("M0")), 8, 1e-3));
}

// 5) peça de frente não esconde o que está mais perto da câmera
{
  const behind = box([0, 0, -2], [4, 4, -1]);       // d=1 (mais perto)
  const deeper = box([0, 0, -5], [4, 4, -4]);       // d=4: coberta; o contrário não vale
  const r = run([deeper, behind]);
  check("A peça mais perto continua visível", near(length(r.visible.get("M1")), 16, 1e-3));
  // O contorno da peça funda coincide com o da peça da frente; a linha visível prevalece e a oculta some.
  check("A peça mais funda não aparece visível nem repete o contorno", !r.visible.get("M0").length && !r.hidden.get("M0").length,
    `${length(r.visible.get("M0"))} / ${length(r.hidden.get("M0"))}`);
}

// 6) material cortado cobre o que está dentro dele
{
  const wall = box([0, 0, -1], [4, 1, 1]);          // atravessa o plano (z=0); base em d=1
  const column = box([1, 0.3, -0.8], [2, 0.7, -0.2]); // embutida: d 0,2..0,8, acima da base da parede
  const cap = [{ points: [[0, 0], [4, 0], [4, 1], [0, 1]], closed: true }];
  const semCap = run([wall, column]);
  check("Sem a tampa do corte, a peça embutida aparece visível", length(semCap.visible.get("M1")) > 2);
  const comCap = run([wall, column], { caps: [cap] });
  check("Com a tampa, a peça embutida fica oculta", !comCap.visible.get("M1").length && near(length(comCap.hidden.get("M1")), 2.8, 1e-3),
    `visível ${length(comCap.visible.get("M1"))} oculto ${length(comCap.hidden.get("M1"))}`);
  check("O contorno da base da parede (sobre o contorno do corte) continua visível", near(length(comCap.visible.get("M0")), 10, 1e-3), length(comCap.visible.get("M0")));
}

// 7) vazio na peça cortada (par/ímpar): o que está no vazio continua visível
{
  const wall = box([0, 0, -1], [6, 6, 1]);
  const post = box([2.5, 2.5, -0.8], [3.5, 3.5, -0.2]);
  const cap = [
    { points: [[0, 0], [6, 0], [6, 6], [0, 6]], closed: true },
    { points: [[2, 2], [4, 2], [4, 4], [2, 4]], closed: true },
  ];
  const r = run([wall, post], { caps: [cap] });
  check("Vazio do contorno cortado deixa a peça visível", near(length(r.visible.get("M1")), 4, 1e-3) && !r.hidden.get("M1").length,
    `visível ${length(r.visible.get("M1"))} oculto ${length(r.hidden.get("M1"))}`);
}

// 8) a parte do triângulo antes do plano foi cortada e não esconde nada
{
  const above = box([0, 0, 0.5], [4, 4, 2]);        // inteiro antes do plano
  const below = box([1, 1, -3], [2, 2, -2]);
  const r = run([above, below]);
  check("Geometria antes do plano não cobre a que está depois", near(length(r.visible.get("M1")), 4, 1e-3) && !r.hidden.get("M1").length);
}

// 9) unidade em mm dá o mesmo resultado
{
  const k = 1000;
  const scaled = (b) => ({ positions: b.positions, indices: b.indices });
  const r = run([scaled(box([0, 0, -2], [4, 4, -1])), scaled(box([2, 1, -5], [8, 3, -4]))], { scale: k });
  check("Em mm: mesmos trechos (ocultos 6000, visíveis 10000)", near(length(r.hidden.get("M1")), 6000, 5) && near(length(r.visible.get("M1")), 10000, 5),
    `${length(r.hidden.get("M1"))} / ${length(r.visible.get("M1"))}`);
}

// 10) DXF: camada _OCULTA tracejada, antes de _VISTA e do corte
{
  const layers = new Map([
    ["IFCWALL", [{ points: [[0, 0], [10, 0]] }]],
    ["IFCWALL_VISTA", [{ points: [[0, 1], [10, 1]] }]],
    ["IFCWALL_OCULTA", [{ points: [[0, 2], [10, 2]] }]],
  ]);
  const dxf = buildDxf(layers, { units: "mm" });
  check("DXF define o tipo de linha HIDDEN", /LTYPE\r\n2\r\nHIDDEN\r\n70\r\n0\r\n3\r\nHidden[^\r]*\r\n72\r\n65\r\n73\r\n2\r\n40\r\n300\r\n49\r\n200\r\n49\r\n-100\r\n/.test(dxf));
  check("Camada _OCULTA usa HIDDEN; as outras, CONTINUOUS", /LAYER\r\n2\r\nIFCWALL_OCULTA\r\n70\r\n0\r\n62\r\n8\r\n6\r\nHIDDEN\r\n/.test(dxf) &&
    /LAYER\r\n2\r\nIFCWALL_VISTA\r\n70\r\n0\r\n62\r\n8\r\n6\r\nCONTINUOUS\r\n/.test(dxf));
  const e = dxf.indexOf("SECTION\r\n2\r\nENTITIES");
  const at = (n) => dxf.indexOf(`\r\n${n}\r\n`, e);
  check("Ordem no arquivo: oculta, vista, corte", at("IFCWALL_OCULTA") < at("IFCWALL_VISTA") && at("IFCWALL_VISTA") < at("IFCWALL"));
  const poly = buildDxf(new Map([
    ["IFCWALL_OCULTA", [{ points: [[0, 0], [1, 0], [1, 1]], closed: false }]],
    ["IFCWALL_VISTA", [{ points: [[0, 0], [1, 0], [1, 1]], closed: true }]],
  ]), { units: "mm" });
  check("Polilinha oculta com tracejado contínuo nos vértices (70 = 128); vista sem o bit",
    /POLYLINE\r\n8\r\nIFCWALL_OCULTA\r\n66\r\n1\r\n10\r\n0\r\n20\r\n0\r\n30\r\n0\r\n70\r\n128\r\n/.test(poly) &&
    /POLYLINE\r\n8\r\nIFCWALL_VISTA\r\n66\r\n1\r\n10\r\n0\r\n20\r\n0\r\n30\r\n0\r\n70\r\n1\r\n/.test(poly));
  check("DXF em metros usa tracejado em metros", /49\r\n0\.2\r\n49\r\n-0\.1\r\n/.test(buildDxf(layers, { units: "m" })));
}

// 11) cutModel de ponta a ponta com um modelo simulado (sem web-ifc)
{
  const { cutModel } = await import("../ifc.js");
  // web-ifc entrega Y para cima: (x, y, z) local = (X, Z, -Y) do mundo.
  const meshOf = (expressID, type, b) => {
    const verts = [];
    for (let i = 0; i < b.positions.length; i += 3) {
      const X = b.positions[i], Y = b.positions[i + 1], Z = b.positions[i + 2];
      verts.push(X, Z, -Y, 0, 0, 1);
    }
    return { expressID, type, verts: Float32Array.from(verts), index: Uint32Array.from(b.indices) };
  };
  const items = [
    meshOf(1, "IFCSLAB", box([0, 0, -2], [10, 10, -1])),
    meshOf(2, "IFCFOOTING", box([3, 3, -5], [5, 5, -4])),
    meshOf(3, "IFCWALL", box([0, 0, -1], [4, 1, 1])),
    meshOf(4, "IFCCOLUMN", box([1, 0.3, -0.8], [2, 0.7, -0.2])),
  ];
  // As peças ficam afastadas para cada caso valer sozinho: deslocamos laje+sapata de y e parede+pilar de x.
  const model = {
    modelID: 0,
    typeOf: (id) => items.find(i => i.expressID === id).type,
    api: {
      StreamAllMeshes: (_m, cb) => {
        for (const it of items) cb({ expressID: it.expressID, geometries: { size: () => 1, get: () => ({ geometryExpressID: it.expressID, flatTransformation: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1] }) } });
      },
      GetGeometry: (_m, id) => {
        const it = items.find(i => i.expressID === id);
        return { GetVertexData: () => it.verts, GetVertexDataSize: () => it.verts.length, GetIndexData: () => it.index, GetIndexDataSize: () => it.index.length, delete() {} };
      },
      GetVertexArray: (v) => v,
      GetIndexArray: (i) => i,
    },
  };
  const options = { scale: 1000, depth: 6, direction: -1 };
  const legacy = cutModel(model, plane, options);
  check("Sem hiddenLines nada vai para linhas ocultas", legacy.hiddenSegmentsByType.size === 0 && legacy.viewSegmentsByType.size > 0);
  const hidden = cutModel(model, plane, { ...options, hiddenLines: true });
  const len = (m, t) => length(m.get(t) || []);
  check("cutModel: peça sob a laje fica só em oculta", len(hidden.viewSegmentsByType, "IFCFOOTING") === 0 && len(hidden.hiddenSegmentsByType, "IFCFOOTING") > 1000,
    `vis ${len(hidden.viewSegmentsByType, "IFCFOOTING")} oc ${len(hidden.hiddenSegmentsByType, "IFCFOOTING")}`);
  check("cutModel: laje inteira visível", near(len(hidden.viewSegmentsByType, "IFCSLAB"), 40000, 1) && len(hidden.hiddenSegmentsByType, "IFCSLAB") === 0);
  check("cutModel: pilar embutido na parede cortada fica oculto", len(hidden.viewSegmentsByType, "IFCCOLUMN") === 0 && near(len(hidden.hiddenSegmentsByType, "IFCCOLUMN"), 2800, 1),
    `vis ${len(hidden.viewSegmentsByType, "IFCCOLUMN")} oc ${len(hidden.hiddenSegmentsByType, "IFCCOLUMN")}`);
  check("cutModel: o corte da parede continua em segmentsByType", hidden.segmentsByType.has("IFCWALL"));
}

console.log(failures ? `\n${failures} verificação(ões) falharam.` : "\nTodas as verificações de linhas ocultas passaram.");
process.exit(failures ? 1 : 0);
