// Casos adicionais de linhas ocultas: node test/hidden-extra.mjs
// Plano vertical, sentido +1/-1, espelhamento, coordenadas UTM grandes, curvas,
// triângulos de perfil e faces quase de perfil.
import { createOcclusionScene } from "../hidden.js";
import { projectMeshDepth } from "../depth.js";
import { makeSectionPlane } from "../section.js";

let failures = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "OK " : "FALHA"} ${name}${ok ? "" : " — " + detail}`);
};
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
const length = (segs = []) => { let l = 0; for (let i = 0; i < segs.length; i += 4) l += Math.hypot(segs[i + 2] - segs[i], segs[i + 3] - segs[i + 1]); return l; };

function box([x, y, z], [X, Y, Z]) {
  return {
    positions: new Float64Array([x,y,z, X,y,z, X,Y,z, x,Y,z, x,y,Z, X,y,Z, X,Y,Z, x,Y,Z]),
    indices: new Uint32Array([0,2,1,0,3,2,4,5,6,4,6,7,0,1,5,0,5,4,3,7,6,3,6,2,0,4,7,0,7,3,1,2,6,1,6,5]),
  };
}
// Cilindro fechado com eixo `axis` ("x" ou "z"), centro c, raio r, de a até b ao longo do eixo.
function cylinder(axis, c, r, a, b, n = 32, phase = 0) {
  const pos = [], idx = [];
  const P = (s, t, h) => (axis === "z" ? [c[0] + s, c[1] + t, h] : [h, c[1] + s, c[2] + t]);
  for (let i = 0; i < n; i++) {
    const ang = (2 * Math.PI * i) / n + phase, s = r * Math.cos(ang), t = r * Math.sin(ang);
    pos.push(...P(s, t, a), ...P(s, t, b));
  }
  const c0 = pos.length / 3; pos.push(...P(0, 0, a));
  const c1 = c0 + 1; pos.push(...P(0, 0, b));
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, a0 = 2 * i, b0 = 2 * i + 1, a1 = 2 * j, b1 = 2 * j + 1;
    idx.push(a0, a1, b1, a0, b1, b0, c0, a1, a0, c1, b0, b1);
  }
  return { positions: new Float64Array(pos), indices: new Uint32Array(idx) };
}
const transform = (m, f) => {
  const p = new Float64Array(m.positions.length);
  for (let i = 0; i < p.length; i += 3) p.set(f(m.positions[i], m.positions[i + 1], m.positions[i + 2]), i);
  return { positions: p, indices: m.indices };
};

function run(plane, meshes, { caps = [], scale = 1, depth = 6, direction = -1 } = {}) {
  const scene = createOcclusionScene(plane, { depth, direction, scale });
  const raw = new Map();
  meshes.forEach((m, i) => {
    scene.addMesh(m.positions, m.indices);
    const out = [];
    projectMeshDepth(m.positions, m.indices, plane, { depth, direction, scale, raw: true }, out);
    raw.set(`M${i}`, out);
  });
  for (const loops of caps) scene.addCap(loops);
  const { visibleByType, hiddenByType } = scene.resolve(raw);
  const r = { vis: (i) => length(visibleByType.get(`M${i}`)), hid: (i) => length(hiddenByType.get(`M${i}`)), visibleByType, hiddenByType };
  return r;
}

// Cena de referência em planta (z=0, olhando para baixo): laje parcial cobrindo metade de uma peça funda.
const planPlane = makeSectionPlane([0, 0, 0], [0, 0, 1]);
const front = box([0, 0, -2], [4, 4, -1]);
const back = box([2, 1, -5], [8, 3, -4]);
const ref = run(planPlane, [front, back]);
check("Referência em planta: oculto 6 m e visível 10 m", near(ref.hid(1), 6, 5e-3) && near(ref.vis(1), 10, 5e-3), `${ref.hid(1)} / ${ref.vis(1)}`);

// 1) Plano vertical (elevação), sentido -1: mesma cena girada para o eixo Y como profundidade.
{
  const plane = makeSectionPlane([0, 0, 0], [0, 1, 0]); // d = -y com direction -1
  const rot = (m) => transform(m, (x, y, z) => [x, z, y]); // profundidade z -> y
  const r = run(plane, [rot(front), rot(back)]);
  check("Elevação (direction -1): oculto 6 m e visível 10 m", near(r.hid(1), 6, 5e-3) && near(r.vis(1), 10, 5e-3), `${r.hid(1)} / ${r.vis(1)}`);
  check("Elevação (direction -1): peça da frente toda visível", near(r.vis(0), 16, 5e-3) && r.hid(0) === 0, `${r.vis(0)} / ${r.hid(0)}`);
}

// 2) Plano vertical, sentido +1: a mesma cena do outro lado do plano.
{
  const plane = makeSectionPlane([0, 0, 0], [0, 1, 0]);
  const rot = (m) => transform(m, (x, y, z) => [x, -z, y]); // profundidade z<0 -> y>0
  const r = run(plane, [rot(front), rot(back)], { direction: 1 });
  check("Elevação (direction +1): oculto 6 m e visível 10 m", near(r.hid(1), 6, 5e-3) && near(r.vis(1), 10, 5e-3), `${r.hid(1)} / ${r.vis(1)}`);
  // Com o sentido errado, nada está na faixa.
  const wrong = run(plane, [rot(front), rot(back)], { direction: -1 });
  check("Elevação: sentido contrário não vê as peças", wrong.vis(1) === 0 && wrong.hid(1) === 0);
}

// 3) Plano inclinado (normal 45°) com sentido +1.
{
  const n = [0, Math.SQRT1_2, Math.SQRT1_2];
  const plane = makeSectionPlane([0, 0, 0], n);
  // Leva a cena de planta para a base (u, v, -n) do plano inclinado.
  const { u, v } = plane;
  const tilt = (m) => transform(m, (x, y, z) => {
    // em planta: d = -z; aqui queremos d = +dot(p, n) (direction +1) e coordenadas (x, y) em (u, v)
    const d = -z;
    return [0, 1, 2].map(k => x * u[k] + y * v[k] + d * n[k]);
  });
  const r = run(plane, [tilt(front), tilt(back)], { direction: 1 });
  check("Plano inclinado (direction +1): oculto 6 m e visível 10 m", near(r.hid(1), 6, 5e-3) && near(r.vis(1), 10, 5e-3), `${r.hid(1)} / ${r.vis(1)}`);
}

// 4) Espelhamento (u invertido): mesmos comprimentos e coordenadas u trocadas de sinal.
{
  const plane = makeSectionPlane([0, 0, 0], [0, 0, 1], { mirror: true });
  const r = run(plane, [front, back]);
  check("Espelhado: oculto 6 m e visível 10 m", near(r.hid(1), 6, 5e-3) && near(r.vis(1), 10, 5e-3), `${r.hid(1)} / ${r.vis(1)}`);
  const h = r.hiddenByType.get("M1");
  let ok = true; for (let i = 0; i < h.length; i += 2) if (h[i] > 1e-9) ok = false; // trecho oculto em x 2..4 -> u -4..-2
  check("Espelhado: trecho oculto em u negativo", ok && h.length > 0);
}

// 5) Coordenadas UTM grandes em mm: modelo em (500 km, 7000 km) e plano no mesmo lugar.
{
  const E = 512345.678, N = 7123456.789, Z = 812.3;
  const plane = makeSectionPlane([E, N, Z], [0, 0, 1]);
  const move = (m) => transform(m, (x, y, z) => [x + E, y + N, z + Z]);
  const r = run(plane, [move(front), move(back)], { scale: 1000 });
  check("UTM em mm: oculto 6000 e visível 10000", near(r.hid(1), 6000, 5) && near(r.vis(1), 10000, 5), `${r.hid(1)} / ${r.vis(1)}`);
  check("UTM em mm: peça da frente sem oculto", near(r.vis(0), 16000, 5) && r.hid(0) === 0, `${r.vis(0)} / ${r.hid(0)}`);
  // Plano alinhado: offset2d desloca u,v para coordenadas grandes (modelo local, desenho em UTM).
  const aligned = { ...makeSectionPlane([0, 0, 0], [0, 0, 1]), offset2d: [E, N] };
  const a = run(aligned, [front, back], { scale: 1000 });
  check("offset2d grande em mm: oculto 6000 e visível 10000", near(a.hid(1), 6000, 5) && near(a.vis(1), 10000, 5), `${a.hid(1)} / ${a.vis(1)}`);
  const seg = a.hiddenByType.get("M1");
  check("offset2d grande: coordenadas na casa de 7e9 mm", seg.length && seg[1] > 7e9 && seg[0] > 5e8);
  // Coincidência fina continua funcionando: caixa isolada não repete o contorno como oculto.
  const solo = run(plane, [move(box([0, 0, -3], [2, 2, -1]))], { scale: 1000 });
  check("UTM em mm: caixa isolada sem oculto repetido", solo.hid(0) === 0 && near(solo.vis(0), 8000, 1), `${solo.vis(0)} / ${solo.hid(0)}`);
}

// 6) Pilar cilíndrico em planta sobre uma sapata maior e uma estaca menor.
{
  const col = cylinder("z", [0, 0], 1, -3, -1);      // d 1..3
  const pile = box([-0.3, -0.3, -5], [0.3, 0.3, -4]); // inteiramente sob o pilar
  const footing = box([-2, -2, -4], [2, 2, -3.5]);    // maior que o pilar
  const r = run(planPlane, [col, pile, footing]);
  const circ = 2 * 32 * Math.sin(Math.PI / 32); // perímetro do polígono de 32 lados
  check("Cilindro: contorno visível igual ao perímetro, sem oculto", near(r.vis(0), circ, 1e-3) && r.hid(0) === 0, `${r.vis(0)} / ${r.hid(0)}`);
  check("Estaca sob o cilindro: toda oculta", r.vis(1) === 0 && near(r.hid(1), 2.4, 1e-3), `${r.vis(1)} / ${r.hid(1)}`);
  check("Sapata maior que o cilindro: contorno externo visível", near(r.vis(2), 16, 1e-3) && r.hid(2) === 0, `${r.vis(2)} / ${r.hid(2)}`);
}

// 7) Tubo horizontal em planta (eixo X): silhuetas visíveis, caixa embaixo oculta onde o tubo passa.
{
  const pipe = cylinder("x", [0, 0, -2], 0.5, 0, 6);   // d 1,5..2,5
  const under = box([2, -1, -4], [3, 1, -3]);          // d 3..4, cruza o tubo em y -0,5..0,5
  const r = run(planPlane, [pipe, under]);
  // A caixa: arestas em x=2 e x=3 de y -1..1 (2 m cada) têm 1 m sob o tubo; arestas em y=±1 (1 m cada) visíveis.
  // O polígono de 32 lados tem meia largura 0,5 (vértice em ângulo 90°): coberto em |y| <= 0,5.
  check("Tubo: trecho da caixa sob o tubo oculto (2 × 1 m)", near(r.hid(1), 2, 5e-3) && near(r.vis(1), 4, 5e-3), `${r.vis(1)} / ${r.hid(1)}`);
  // As arestas da tesselagem (vincos > 1°) aparecem; as de baixo coincidem em planta com as de cima.
  check("Tubo: 17 geratrizes de cima visíveis + 2 extremidades, sem oculto", near(r.vis(0), 17 * 6 + 2, 1e-2) && r.hid(0) === 0, `${r.vis(0)} / ${r.hid(0)}`);
  // Girando a tesselagem meio passo em torno de z (fase π/2 + passo/2), as de baixo não coincidem mais com as de cima.
  const twisted = cylinder("x", [0, 0, -2], 0.5, 0, 6, 31, Math.PI / 2 + Math.PI / 31);
  const t = run(planPlane, [twisted]);
  // 31 geratrizes: as da metade de cima (16 ou 15) visíveis, as de baixo ocultas.
  check("Tubo de 31 lados: geratrizes de baixo ocultas", t.hid(0) >= 14 * 6 - 1e-2 && t.vis(0) >= 15 * 6, `${t.vis(0)} / ${t.hid(0)}`);
}

// 8) Triângulos de perfil (face vertical em planta) não escondem o que passa "sob" a linha deles.
{
  const plate = { // placa vertical sem espessura em x = 1, de y 0..4, z -3..-1
    positions: new Float64Array([1, 0, -3, 1, 4, -3, 1, 4, -1, 1, 0, -1]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  };
  const deep = box([0, 1, -5], [2, 2, -4]); // cruza a linha x=1
  const r = run(planPlane, [plate, deep]);
  check("Face de perfil não cobre arestas que a cruzam", near(r.vis(1), 6, 1e-3) && r.hid(1) < 2e-3, `${r.vis(1)} / ${r.hid(1)}`);
}

// 9) Face quase de perfil (muito inclinada) não esconde aresta vizinha fora dela.
{
  // Face de x=1 (z=-1, d=1) até x=1,001 (z=-3, d=3): gradiente de 2000 m/m em planta.
  const steep = {
    positions: new Float64Array([1, 0, -1, 1, 4, -1, 1.001, 4, -3, 1.001, 0, -3]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  };
  // A 1 mm (fora da folga de 0,5 mm) a aresta da viga fica inteira visível.
  const beam = box([0, 1, -1.5], [0.999, 2, -1]);
  const r = run(planPlane, [steep, beam], { scale: 1000 });
  check("Face quase de perfil não esconde aresta 1 mm ao lado", near(r.vis(1), 3998, 1) && r.hid(1) === 0, `visível ${r.vis(1)} oculto ${r.hid(1)}`);
  // A 0,3 mm a aresta praticamente coincide com a borda da face (que é desenhada); não pode virar tracejado.
  const close = run(planPlane, [steep, box([0, 1, -1.5], [0.9997, 2, -1])], { scale: 1000 });
  check("Aresta a 0,3 mm da borda inclinada não vira oculta", close.hid(1) === 0 && near(close.vis(0), 8000 + 2, 2), `oculto ${close.hid(1)} borda ${close.vis(0)}`);
}

// 10) Peça cortada com furo e sentido +1 (olhando para cima, a partir de um plano em z=0).
{
  const wall = box([0, 0, -1], [6, 6, 1]);
  const inHole = box([2.5, 2.5, 0.2], [3.5, 3.5, 0.8]);  // dentro do furo: visível
  const inside = box([0.5, 0.5, 0.2], [1.5, 1.5, 0.8]);  // dentro do material: oculta
  const cap = [
    { points: [[0, 0], [6, 0], [6, 6], [0, 6]], closed: true },
    { points: [[2, 2], [4, 2], [4, 4], [2, 4]], closed: true },
  ];
  const r = run(planPlane, [wall, inHole, inside], { caps: [cap], direction: 1 });
  check("Sentido +1: peça no furo visível", near(r.vis(1), 4, 1e-3) && r.hid(1) === 0, `${r.vis(1)} / ${r.hid(1)}`);
  check("Sentido +1: peça no material cortado oculta", r.vis(2) === 0 && near(r.hid(2), 4, 1e-3), `${r.vis(2)} / ${r.hid(2)}`);
}

// 11) Muitos triângulos grandes (lista "big" da grade) e consultas fora da grade.
{
  const meshes = [];
  for (let i = 0; i < 40; i++) meshes.push(box([0, i * 0.01, -1 - i * 0.01], [100, 100, -1 - i * 0.01 + 0.005]));
  meshes.push(box([200, 200, -5], [201, 201, -4])); // longe de tudo
  meshes.push(box([10, 10, -5], [11, 11, -4]));     // sob as lajes
  const r = run(planPlane, meshes, { depth: 6 });
  check("Grade: peça fora das lajes visível", near(r.vis(40), 4, 1e-3) && r.hid(40) === 0);
  check("Grade: peça sob lajes grandes oculta", r.vis(41) === 0 && near(r.hid(41), 4, 1e-3), `${r.vis(41)} / ${r.hid(41)}`);
}

// 12) Arestas curtas (< 2 mm): parafuso de raio 5 mm tesselado em 32 lados (lado ~1 mm).
{
  const bolt = transform(cylinder("z", [0, 0], 0.005, -3, -1), (x, y, z) => [x + 2, y + 2, z]);
  const circ = 2 * 32 * 0.005 * Math.sin(Math.PI / 32) * 1000; // perímetro em mm
  const alone = run(planPlane, [bolt], { scale: 1000 });
  check("Aresta curta isolada continua visível", near(alone.vis(0), circ, 0.05) && alone.hid(0) === 0, `${alone.vis(0)} / ${alone.hid(0)} (esperado ${circ})`);
  const covered = run(planPlane, [box([0, 0, -0.9], [4, 4, -0.5]), bolt], { scale: 1000 });
  check("Aresta curta sob a laje fica oculta, não visível", covered.vis(1) === 0 && near(covered.hid(1), circ, 0.05), `${covered.vis(1)} / ${covered.hid(1)} (esperado ${circ})`);
}

console.log(failures ? `\n${failures} verificação(ões) falharam.` : "\nTodas as verificações adicionais de linhas ocultas passaram.");
process.exit(failures ? 1 : 0);
