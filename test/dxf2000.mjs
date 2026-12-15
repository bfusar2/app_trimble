// Hachura nativa (HATCH) e DXF 2000: node test/dxf2000.mjs
import { buildDxf, buildDxfBlobAsync } from "../dxf.js";
import { hatchBoundaries } from "../drawing.js";
import { makeSectionPlane, chainSegments } from "../section.js";
import { cutModel } from "../ifc.js";

let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "OK " : "FALHA"} ${name}${ok ? "" : " — " + detail}`); };
const sq = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

// Lê o DXF em pares [código, valor]
const pairs = (dxf) => { const l = dxf.split("\r\n"); const out = []; for (let i = 0; i + 1 < l.length; i += 2) out.push([l[i].trim(), l[i + 1]]); return out; };
const entities = (dxf) => {
  const p = pairs(dxf), start = p.findIndex(([c, v], i) => c === "2" && v === "ENTITIES" && p[i - 1][1] === "SECTION");
  const end = p.findIndex(([c, v], i) => i > start && c === "0" && v === "ENDSEC");
  const list = [];
  for (const pair of p.slice(start + 1, end)) { if (pair[0] === "0") list.push({ type: pair[1], groups: [] }); else list.at(-1).groups.push(pair); }
  return list;
};
const get = (e, code) => e.groups.filter(([c]) => c === String(code)).map(([, v]) => v);

const layers = () => new Map([
  ["HACHURA", [
    { hatch: [{ points: sq(0, 0, 4000, 4000), outer: true }, { points: sq(1000, 1000, 2000, 2000), outer: false }], points: [] },
    { hatch: [{ points: sq(6000, 0, 3000, 500), outer: true }] },
  ]],
  ["IFCWALL", [{ points: sq(0, 0, 4000, 4000), closed: true }, { points: [[0, 0], [4000, 4000]] }]],
  ["IFCWALL_OCULTA", [{ points: [[0, 5200], [4000, 5200], [4000, 6000]] }]],
  ["PONTOS", [{ points: [[100, 100]], point: true }, { points: [[100, 100]], circle: 50 }, { points: [[200, 200]], text: "Pilar C8 – ação", height: 100 }]],
]);

// 1) formato
const dxf = buildDxf(layers(), { units: "mm" });
check("Com hachura nativa o arquivo sai em AC1015 (DXF 2000)", /\$ACADVER\r\n1\r\nAC1015\r\n/.test(dxf));
check("Sem hachura nativa continua AC1009 (R12)", /\$ACADVER\r\n1\r\nAC1009\r\n/.test(buildDxf(new Map([["IFCWALL", [{ points: [[0, 0], [1, 1]] }]]]), { units: "mm" })));
check("Estrutura termina com OBJECTS e EOF", dxf.includes("2\r\nOBJECTS\r\n") && dxf.endsWith("0\r\nEOF\r\n"));
check("Não sobram marcadores do modelo", !dxf.includes("@@"));
check("$INSUNITS = 4 (mm) e 6 (m)", /\$INSUNITS\r\n70\r\n4\r\n/.test(dxf) && /\$INSUNITS\r\n70\r\n6\r\n/.test(buildDxf(layers(), { units: "m" })));
check("$EXTMIN/$EXTMAX vêm das coordenadas", /\$EXTMIN\r\n10\r\n0\r\n20\r\n0\r\n/.test(dxf) && /\$EXTMAX\r\n10\r\n9000\r\n20\r\n6000\r\n/.test(dxf));

// 2) HATCH
const ents = entities(dxf);
const hatches = ents.filter(e => e.type === "HATCH");
check("Uma entidade HATCH por peça", hatches.length === 2);
const h0 = hatches[0];
check("HATCH: subclasse, padrão ANSI31 predefinido, não associativo", get(h0, 100).includes("AcDbHatch") && get(h0, 2)[0] === "ANSI31" && get(h0, 70)[0] === "0" && get(h0, 71)[0] === "0");
check("HATCH: dois contornos, externo (3) e ilha (2), polilinha fechada", get(h0, 91)[0] === "2" && get(h0, 92).join() === "3,2" && get(h0, 73).join() === "1,1" && get(h0, 93).join() === "4,4");
check("HATCH: estilo normal (par/ímpar)", get(h0, 75)[0] === "0");
check("HATCH: escala e linha do padrão a 45° com 100 mm de distância",
  Math.abs(get(h0, 41)[0] - 100 / 3.175) < 1e-6 && get(h0, 53)[0] === "45" &&
  Math.abs(Math.hypot(+get(h0, 45)[0], +get(h0, 46)[0]) - 100) < 1e-4, `${get(h0, 41)} ${get(h0, 45)} ${get(h0, 46)}`);
const hm = entities(buildDxf(layers(), { units: "m" })).find(e => e.type === "HATCH");
check("Em metros a distância das linhas é 0,1 m", Math.abs(Math.hypot(+get(hm, 45)[0], +get(hm, 46)[0]) - 0.1) < 1e-6);

// 3) outras entidades no formato 2000
check("Polilinha vira LWPOLYLINE com contagem e flag de fechada", ents.some(e => e.type === "LWPOLYLINE" && get(e, 90)[0] === "4" && get(e, 70)[0] === "1"));
check("Segmento de dois pontos vira LINE", ents.some(e => e.type === "LINE"));
check("LWPOLYLINE _OCULTA usa o bit 128 (tracejado contínuo)", ents.some(e => e.type === "LWPOLYLINE" && get(e, 8)[0] === "IFCWALL_OCULTA" && get(e, 70)[0] === "128"));
check("TEXT com acento sai como \\U+XXXX (ANSI_1252)", ents.some(e => e.type === "TEXT" && get(e, 1)[0] === "Pilar C8 \\U+2013 a\\U+00E7\\U+00E3o"));
check("POINT e CIRCLE têm subclasse", ents.some(e => e.type === "POINT" && get(e, 100).includes("AcDbPoint")) && ents.some(e => e.type === "CIRCLE" && get(e, 100).includes("AcDbCircle")));

// 4) handles, camadas e tipos de linha
const handles = ents.map(e => parseInt(get(e, 5)[0], 16));
check("Toda entidade tem handle único e pertence ao *Model_Space (330 17)", handles.every(Number.isInteger) && new Set(handles).size === handles.length && ents.every(e => get(e, 330)[0] === "17"));
const seed = parseInt(/\$HANDSEED\r\n5\r\n([0-9A-F]+)\r\n/.exec(dxf)[1], 16);
const allHandles = pairs(dxf).filter(([c], i, p) => (c === "5" && p[i - 1]?.[0] !== "9") || c === "105").map(([, v]) => parseInt(v, 16));
check("$HANDSEED maior que qualquer handle do arquivo", allHandles.every(h => h < seed), `seed ${seed}`);
const p = pairs(dxf);
const table = (name) => { const i = p.findIndex(([c, v], k) => c === "2" && v === name && p[k - 1][1] === "TABLE"); return { count: +p[i + 4][1], end: p.findIndex(([c, v], k) => k > i && c === "0" && v === "ENDTAB") - i, i }; };
const countOf = (name, rec) => { const t = table(name); return { declared: t.count, actual: p.slice(t.i, t.i + t.end).filter(([c, v]) => c === "0" && v === rec).length }; };
check("Contagem da tabela LTYPE confere (4)", countOf("LTYPE", "LTYPE").declared === 4 && countOf("LTYPE", "LTYPE").actual === 4);
check("Contagem da tabela LAYER confere (camada 0 + 4)", countOf("LAYER", "LAYER").declared === 5 && countOf("LAYER", "LAYER").actual === 5);
check("Camada _OCULTA usa o tipo HIDDEN com padrão 200/-100", /LTYPE\r\n5\r\n[0-9A-F]+\r\n330\r\n2\r\n100\r\nAcDbSymbolTableRecord\r\n100\r\nAcDbLinetypeTableRecord\r\n2\r\nHIDDEN\r\n70\r\n0\r\n3\r\nHidden[^\r]*\r\n72\r\n65\r\n73\r\n2\r\n40\r\n300\r\n49\r\n200\r\n74\r\n0\r\n49\r\n-100\r\n74\r\n0\r\n/.test(dxf) &&
  /2\r\nIFCWALL_OCULTA\r\n70\r\n0\r\n62\r\n8\r\n6\r\nHIDDEN\r\n/.test(dxf));
const order = (n) => ents.findIndex(e => get(e, 8)[0] === n);
check("Ordem no arquivo: oculta, hachura, corte", order("IFCWALL_OCULTA") < order("HACHURA") && order("HACHURA") < order("IFCWALL"));

// 5) chunks assíncronos, mesmo conteúdo
const blob = await buildDxfBlobAsync(layers(), { units: "mm" });
check("buildDxfBlobAsync gera o mesmo arquivo", await blob.text() === dxf);
check("version: 'r12' ignora hachura nativa sem quebrar", /AC1009/.test(buildDxf(layers(), { units: "mm", version: "r12" })));

// 6) contornos da peça para o HATCH
{
  const segs = (rings) => rings.flatMap(r => r.flatMap((a, i) => { const b = r[(i + 1) % r.length]; return [a[0], a[1], b[0], b[1]]; }));
  const lines = chainSegments(segs([sq(0, 0, 10, 10), sq(3, 3, 4, 4)]), 0.001);
  const h = hatchBoundaries(lines);
  check("hatchBoundaries: externo e ilha", h.hatch.length === 2 && h.hatch.filter(x => x.outer).length === 1 && h.hatch.find(x => x.outer).points.length === 4);
  check("hatchBoundaries: linhas abertas não geram hachura", hatchBoundaries(chainSegments([0, 0, 5, 0, 5, 0, 5, 5], 0.001)) === null);
}

// 7) cutModel com modelo simulado: hatchNative devolve contornos, não linhas
{
  const plane = makeSectionPlane([0, 0, 1], [0, 0, 1]);
  const boxMesh = (id, [x, y, z], [X, Y, Z]) => {
    const P = [x,y,z, X,y,z, X,Y,z, x,Y,z, x,y,Z, X,y,Z, X,Y,Z, x,Y,Z], verts = [];
    for (let i = 0; i < P.length; i += 3) verts.push(P[i], P[i + 2], -P[i + 1], 0, 0, 1);
    return { expressID: id, verts: Float32Array.from(verts), index: Uint32Array.from([0,2,1,0,3,2,4,5,6,4,6,7,0,1,5,0,5,4,3,7,6,3,6,2,0,4,7,0,7,3,1,2,6,1,6,5]) };
  };
  const items = [boxMesh(1, [0, 0, 0], [5, 0.2, 3]), boxMesh(2, [0, 2, 0], [0.2, 6, 3])];
  const model = { modelID: 0, typeOf: () => "IFCWALL", api: {
    StreamAllMeshes: (_m, cb) => { for (const it of items) cb({ expressID: it.expressID, geometries: { size: () => 1, get: () => ({ geometryExpressID: it.expressID, flatTransformation: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1] }) } }); },
    GetGeometry: (_m, id) => { const it = items[id - 1]; return { GetVertexData: () => it.verts, GetVertexDataSize: () => it.verts.length, GetIndexData: () => it.index, GetIndexDataSize: () => it.index.length, delete() {} }; },
    GetVertexArray: (v) => v, GetIndexArray: (i) => i } };
  const lines = cutModel(model, plane, { scale: 1000, hatching: true });
  const native = cutModel(model, plane, { scale: 1000, hatching: true, hatchNative: true });
  const off = cutModel(model, plane, { scale: 1000, hatchNative: true });
  check("cutModel: sem hatchNative continua devolvendo linhas", lines.hatchLines.length > 10 && lines.hatchPieces.length === 0);
  check("cutModel: hatchNative devolve um contorno por peça e nenhuma linha", native.hatchLines.length === 0 && native.hatchPieces.length === 2 &&
    native.hatchPieces.every(p => p.hatch.length === 1 && p.hatch[0].points.length === 4));
  check("cutModel: sem hatching não há hachura, nativa ou não", off.hatchPieces.length === 0 && off.hatchLines.length === 0);
}

// 8) R12 sem mudança: a camada HACHURA (linhas) continua na ordem em que chegou, como no v15
{
  const packed = { packed: true, count: 1, coords: Float64Array.from([0, 0, 1, 1]), offsets: Uint32Array.from([0, 2]), closed: Uint8Array.from([0]) };
  const r12 = entities(buildDxf(new Map([["IFCWALL", [{ points: [[5, 5], [6, 6]] }]], ["HACHURA", packed]]), { units: "mm" }));
  check("R12: HACHURA em linhas não muda de lugar na ordem de desenho", get(r12[0], 8)[0] === "IFCWALL" && get(r12.at(-1), 8)[0] === "HACHURA");
}

// 9) vista inicial e extensão: o CAD abre olhando o desenho, mesmo em coordenadas UTM
{
  const utm = buildDxf(new Map([["HACHURA", [{ hatch: [{ points: sq(7e9, 7.4e9, 4000, 2000), outer: true }] }]]]), { units: "mm" });
  const pv = pairs(utm), i = pv.findIndex(([c, v]) => c === "2" && v === "*Active");
  const vp = (code) => +pv.slice(i).find(([c]) => c === String(code))[1];
  check("VPORT *Active centrada na extensão", vp(12) === 7e9 + 2000 && vp(22) === 7.4e9 + 1000, `${vp(12)} ${vp(22)}`);
  check("VPORT *Active com altura que cabe o desenho", vp(40) >= 2000 && vp(40) * 1.34 >= 4000 && vp(40) < 5000, `${vp(40)}`);
  check("$EXTMIN/$EXTMAX com Z = 0", /\$EXTMIN\r\n10\r\n[^\r]+\r\n20\r\n[^\r]+\r\n30\r\n0\.0\r\n/.test(utm) && /\$EXTMAX\r\n10\r\n[^\r]+\r\n20\r\n[^\r]+\r\n30\r\n0\.0\r\n/.test(utm));
  check("Arquivo DXF 2000 só com ASCII (ANSI_1252 seguro)", !/[^\x00-\x7f]/.test(dxf));
}

// 10) camadas de vários IFCs ({ chunks }) misturando hachura nativa e polilinhas empacotadas
{
  const packed = { packed: true, count: 2, coords: Float64Array.from([0, 0, 1, 0, 1, 1, 5, 5, 6, 6]), offsets: Uint32Array.from([0, 3, 5]), closed: Uint8Array.from([1, 0]) };
  const mixed = buildDxf(new Map([
    ["HACHURA", { chunks: [[{ hatch: [{ points: sq(0, 0, 10, 10), outer: true }] }], [{ hatch: [{ points: sq(20, 0, 10, 10), outer: true }] }]] }],
    ["IFCWALL", { chunks: [packed, [{ points: [[0, 0], [2, 2], [3, 1]] }]] }],
  ]), { units: "mm" });
  const em = entities(mixed);
  check("Vários IFCs: HATCH de cada modelo e polilinhas empacotadas", em.filter(e => e.type === "HATCH").length === 2 &&
    em.filter(e => e.type === "LWPOLYLINE").length === 2 && em.filter(e => e.type === "LINE").length === 1, em.map(e => e.type).join());
  const hs = em.map(e => parseInt(get(e, 5)[0], 16)), sd = parseInt(/\$HANDSEED\r\n5\r\n([0-9A-F]+)\r\n/.exec(mixed)[1], 16);
  check("Vários IFCs: handles únicos e abaixo de $HANDSEED", new Set(hs).size === hs.length && hs.every(h => h < sd));
}

// 11) hatchBoundaries: ilha dentro de vazio, laço sem área e coordenadas UTM
{
  const segs = (rings) => rings.flatMap(r => r.flatMap((a, i) => { const b = r[(i + 1) % r.length]; return [a[0], a[1], b[0], b[1]]; }));
  const nested = hatchBoundaries(chainSegments(segs([sq(0, 0, 30, 30), sq(5, 5, 20, 20), sq(10, 10, 10, 10)]), 0.001));
  check("hatchBoundaries: ilha dentro do vazio mantém os 3 laços, só 1 externo", nested.hatch.length === 3 && nested.hatch.filter(x => x.outer).length === 1);
  const flat = hatchBoundaries([{ closed: true, points: [[0, 0], [5, 0], [10, 0]] }, { closed: true, points: sq(0, 0, 1, 1) }]);
  check("hatchBoundaries: laço sem área é descartado", flat.hatch.length === 1);
  check("hatchBoundaries: só laços sem área não geram hachura", hatchBoundaries([{ closed: true, points: [[0, 0], [5, 5], [10, 10]] }]) === null);
  const big = hatchBoundaries([{ closed: true, points: sq(7e9, 7.4e9, 200, 200) }, { closed: true, points: sq(7e9 + 50, 7.4e9 + 50, 100, 100) }]);
  check("hatchBoundaries: coordenadas UTM em mm", big.hatch.length === 2 && big.hatch.filter(x => x.outer).length === 1);
}

console.log(failures ? `\n${failures} verificação(ões) falharam.` : "\nTodas as verificações do DXF 2000 passaram.");
process.exit(failures ? 1 : 0);
