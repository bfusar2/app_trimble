// Linhas ocultas da vista em profundidade.
//
// A câmera fica sobre o plano da tesoura e olha para dentro da faixa. Cada segmento projetado
// (u, v, profundidade d) é comparado com os triângulos e com as peças cortadas que estão mais
// perto da câmera. O trecho coberto vira linha oculta; o restante, linha visível.
//
//  - Triângulo: cobre a aresta onde ela passa por dentro dele e ele tem profundidade menor.
//    A parte do triângulo antes do plano (d < 0) foi removida pelo corte e não cobre nada.
//  - Peça cortada: o material cortado tem "tampa" em d = 0. Tudo que está dentro do contorno
//    fechado da peça, atrás da tampa, fica oculto (par/ímpar mantém os vazios).
//
// Tudo em unidades de saída (mm ou m) e profundidade na mesma unidade.
// Não depende do web-ifc nem do Trimble, para poder ser testado isoladamente.

const TOL_M = 0.001; // 1 mm: tolerância de coincidência

function growable(stride) {
  let data = new Float64Array(stride * 4096), n = 0;
  return {
    push(...v) {
      if ((n + 1) * stride > data.length) {
        const next = new Float64Array(data.length * 2);
        next.set(data);
        data = next;
      }
      data.set(v, n * stride);
      n++;
    },
    get count() { return n; },
    get data() { return data; },
  };
}

/** Grade uniforme para achar candidatos por caixa envolvente. Itens muito grandes ficam à parte. */
class Grid {
  constructor(boxes, n, targetCells) {
    this.n = n;
    this.stamp = new Int32Array(n);
    this.mark = 0;
    this.boxes = boxes;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      if (boxes[4 * i] < minX) minX = boxes[4 * i];
      if (boxes[4 * i + 1] < minY) minY = boxes[4 * i + 1];
      if (boxes[4 * i + 2] > maxX) maxX = boxes[4 * i + 2];
      if (boxes[4 * i + 3] > maxY) maxY = boxes[4 * i + 3];
    }
    if (!n) { minX = minY = 0; maxX = maxY = 1; }
    const w = Math.max(maxX - minX, 1e-9), h = Math.max(maxY - minY, 1e-9);
    const side = Math.min(512, Math.max(8, Math.ceil(Math.sqrt(targetCells))));
    this.cell = Math.max(w, h) / side;
    this.minX = minX; this.minY = minY;
    this.nx = Math.max(1, Math.ceil(w / this.cell));
    this.ny = Math.max(1, Math.ceil(h / this.cell));
    const total = this.nx * this.ny;
    const maxCells = 256;
    this.big = [];
    const counts = new Int32Array(total + 1);
    const sp = new Int32Array(4);
    const span = (i) => {
      sp[0] = Math.min(this.nx - 1, Math.max(0, Math.floor((boxes[4 * i] - minX) / this.cell)));
      sp[1] = Math.min(this.ny - 1, Math.max(0, Math.floor((boxes[4 * i + 1] - minY) / this.cell)));
      sp[2] = Math.min(this.nx - 1, Math.max(0, Math.floor((boxes[4 * i + 2] - minX) / this.cell)));
      sp[3] = Math.min(this.ny - 1, Math.max(0, Math.floor((boxes[4 * i + 3] - minY) / this.cell)));
    };
    const isBig = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      span(i);
      const x0 = sp[0], y0 = sp[1], x1 = sp[2], y1 = sp[3];
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > maxCells) { isBig[i] = 1; this.big.push(i); continue; }
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) counts[y * this.nx + x + 1]++;
    }
    for (let c = 0; c < total; c++) counts[c + 1] += counts[c];
    this.start = counts;
    this.items = new Int32Array(counts[total]);
    const fill = counts.slice(0, total);
    for (let i = 0; i < n; i++) {
      if (isBig[i]) continue;
      span(i);
      const x0 = sp[0], y0 = sp[1], x1 = sp[2], y1 = sp[3];
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) this.items[fill[y * this.nx + x]++] = i;
    }
  }

  forEach(minX, minY, maxX, maxY, fn) {
    if (++this.mark === 0x7fffffff) { this.stamp.fill(0); this.mark = 1; }
    const mark = this.mark, stamp = this.stamp, boxes = this.boxes;
    const visit = (i) => {
      if (stamp[i] === mark) return;
      stamp[i] = mark;
      if (boxes[4 * i] > maxX || boxes[4 * i + 2] < minX || boxes[4 * i + 1] > maxY || boxes[4 * i + 3] < minY) return;
      fn(i);
    };
    for (const i of this.big) visit(i);
    const clampX = (v) => Math.min(this.nx - 1, Math.max(0, Math.floor((v - this.minX) / this.cell)));
    const clampY = (v) => Math.min(this.ny - 1, Math.max(0, Math.floor((v - this.minY) / this.cell)));
    const x0 = clampX(minX), y0 = clampY(minY), x1 = clampX(maxX), y1 = clampY(maxY);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const c = y * this.nx + x;
        for (let k = this.start[c]; k < this.start[c + 1]; k++) visit(this.items[k]);
      }
    }
  }
}

// Restringe [lim0, lim1] ao conjunto c0 + c1 * t >= 0. Devolve false se ficar vazio.
const lim = new Float64Array(2);
function clip(c0, c1) {
  if (Math.abs(c1) < 1e-12) return c0 >= 0;
  const t = -c0 / c1;
  if (c1 > 0) { if (t > lim[0]) lim[0] = t; } else if (t < lim[1]) lim[1] = t;
  return lim[1] > lim[0];
}

/**
 * Cena de oclusão. addMesh/addCap recebem a geometria ao longo da leitura; resolve() classifica.
 * plane: { point, normal, u, v, offset2d } já no espaço do IFC; scale: 1000 (mm) ou 1 (m).
 */
export function createOcclusionScene(plane, { depth, direction = -1, scale = 1000 }) {
  if (!Number.isFinite(depth) || depth <= 0) throw new Error("Profundidade inválida para linhas ocultas.");
  const TOL = TOL_M * scale;
  const DEPTH_TOL = 2 * TOL;
  const IN_TOL = 0.5 * TOL;
  const GAP = 3 * TOL;
  const MIN_HIDDEN = 2 * TOL;
  const maxD = depth * scale + DEPTH_TOL;
  const [px, py, pz] = plane.point, [nx, ny, nz] = plane.normal;
  const [ux, uy, uz] = plane.u, [vx, vy, vz] = plane.v;
  const ox = plane.offset2d?.[0] || 0, oy = plane.offset2d?.[1] || 0;
  const tris = growable(9); // ax, ay, bx, by, cx, cy, d(a), gradiente x, gradiente y
  const groups = []; // peças cortadas: { loops: [Float64Array], box }

  function addMesh(positions, indices) {
    const nv = positions.length / 3;
    const U = new Float64Array(nv), W = new Float64Array(nv), D = new Float64Array(nv);
    for (let i = 0; i < nv; i++) {
      const x = positions[3 * i], y = positions[3 * i + 1], z = positions[3 * i + 2];
      U[i] = (x * ux + y * uy + z * uz + ox) * scale;
      W[i] = (x * vx + y * vy + z * vz + oy) * scale;
      D[i] = direction * ((x - px) * nx + (y - py) * ny + (z - pz) * nz) * scale;
    }
    for (let t = 0; t < indices.length; t += 3) {
      let a = indices[t], b = indices[t + 1], c = indices[t + 2];
      const da = D[a], db = D[b], dc = D[c];
      if (Math.max(da, db, dc) < -TOL) continue; // inteiro antes do plano: removido pelo corte
      if (Math.min(da, db, dc) > maxD) continue; // atrás de tudo que a faixa mostra
      let det = (U[b] - U[a]) * (W[c] - W[a]) - (U[c] - U[a]) * (W[b] - W[a]);
      if (Math.abs(det) < TOL * TOL * 1e-3) continue; // de perfil: não cobre nada
      if (det < 0) { const s = b; b = c; c = s; det = -det; }
      const dB = D[b] - D[a], dC = D[c] - D[a];
      const gx = (dB * (W[c] - W[a]) - dC * (W[b] - W[a])) / det;
      const gy = ((U[b] - U[a]) * dC - (U[c] - U[a]) * dB) / det;
      tris.push(U[a], W[a], U[b], W[b], U[c], W[c], D[a], gx, gy);
    }
  }

  /** loops: polilinhas fechadas [{ points: [[x,y]...] }] de UMA peça cortada, em unidades de saída. */
  function addCap(loops) {
    const closed = loops.filter(l => l.closed !== false && l.points.length >= 3);
    if (!closed.length) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const arrays = closed.map(l => {
      const a = new Float64Array(l.points.length * 2);
      l.points.forEach(([x, y], i) => {
        a[2 * i] = x; a[2 * i + 1] = y;
        if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y;
      });
      return a;
    });
    groups.push({ loops: arrays, box: [minX, minY, maxX, maxY] });
  }

  function resolve(rawByType, { onProgress = null } = {}) {
    const n = tris.count, td = tris.data;
    const triBoxes = new Float64Array(n * 4);
    for (let i = 0; i < n; i++) {
      const o = 9 * i;
      triBoxes[4 * i] = Math.min(td[o], td[o + 2], td[o + 4]);
      triBoxes[4 * i + 1] = Math.min(td[o + 1], td[o + 3], td[o + 5]);
      triBoxes[4 * i + 2] = Math.max(td[o], td[o + 2], td[o + 4]);
      triBoxes[4 * i + 3] = Math.max(td[o + 1], td[o + 3], td[o + 5]);
    }
    const triGrid = new Grid(triBoxes, n, n / 2);
    const capBoxes = new Float64Array(groups.length * 4);
    groups.forEach((g, i) => capBoxes.set(g.box, 4 * i));
    const capGrid = new Grid(capBoxes, groups.length, groups.length);

    const iv = []; // intervalos [lo, hi] cobertos da aresta atual
    let total = 0, done = 0, lastTick = Date.now();
    for (const segs of rawByType.values()) total += segs.length / 6;

    const visibleByType = new Map(), hiddenByType = new Map();
    for (const [type, segs] of rawByType) {
      const visible = [], hidden = [];
      for (let s = 0; s < segs.length; s += 6) {
        if (onProgress && ++done % 2000 === 0 && Date.now() - lastTick >= 300) {
          lastTick = Date.now();
          onProgress({ phase: "hidden", done, total });
        }
        classifyEdge(segs[s], segs[s + 1], segs[s + 2], segs[s + 3], segs[s + 4], segs[s + 5], visible, hidden);
      }
      visibleByType.set(type, visible);
      hiddenByType.set(type, hidden);
    }
    if (onProgress) onProgress({ phase: "hidden", done: total, total });

    // Linha oculta que coincide com uma visível (contorno de cima e de baixo, por exemplo) não se repete,
    // e trechos sobrepostos do mesmo tipo (peças que dividem uma aresta) viram um só.
    const all = [];
    for (const v of visibleByType.values()) for (let i = 0; i < v.length; i += 4) all.push(v[i], v[i + 1], v[i + 2], v[i + 3]);
    for (const [type, h] of hiddenByType) {
      const rest = subtractCollinear(h, all, false);
      hiddenByType.set(type, subtractCollinear(rest, rest, true));
    }
    for (const [type, v] of visibleByType) visibleByType.set(type, subtractCollinear(v, v, true));
    return { visibleByType, hiddenByType };

    function classifyEdge(ax, ay, ad, bx, by, bd, visible, hidden) {
      const dx = bx - ax, dy = by - ay, dd = bd - ad;
      const len = Math.hypot(dx, dy);
      if (len <= 1e-9) return;
      iv.length = 0;
      // Cobertura menor que TOL é ruído, a não ser que seja a aresta inteira (aresta curta).
      const whole = TOL * 1e-3 / len;
      const counts = (a, b) => (b - a) * len >= TOL || (a <= whole && b >= 1 - whole);
      const minX = Math.min(ax, bx) - IN_TOL, maxX = Math.max(ax, bx) + IN_TOL;
      const minY = Math.min(ay, by) - IN_TOL, maxY = Math.max(ay, by) + IN_TOL;

      triGrid.forEach(minX, minY, maxX, maxY, (i) => {
        const o = 9 * i;
        lim[0] = 0; lim[1] = 1;
        for (let k = 0; k < 3; k++) {
          const a = o + 2 * k, b = o + 2 * ((k + 1) % 3);
          const px0 = td[a], py0 = td[a + 1], qx = td[b], qy = td[b + 1];
          const sx = qx - px0, sy = qy - py0, sl = Math.hypot(sx, sy);
          // dentro (triângulo anti-horário): produto vetorial >= 0, com folga IN_TOL
          if (!clip(sx * (ay - py0) - sy * (ax - px0) + IN_TOL * sl, sx * dy - sy * dx)) return;
        }
        // profundidade do triângulo menos a da aresta: precisa ser menor que -DEPTH_TOL
        const gx = td[o + 7], gy = td[o + 8];
        const tA = td[o + 6] + gx * (ax - td[o]) + gy * (ay - td[o + 1]);
        const tSlope = gx * dx + gy * dy;
        if (!clip(-(tA - ad) - DEPTH_TOL, -(tSlope - dd))) return;
        // só vale onde o triângulo existe depois do plano
        if (!clip(tA + TOL, tSlope)) return;
        if (counts(lim[0], lim[1])) iv.push(lim[0], lim[1]);
      });

      capGrid.forEach(minX, minY, maxX, maxY, (gi) => {
        // só depois de DEPTH_TOL de profundidade: contornos no próprio plano não se escondem
        lim[0] = 0; lim[1] = 1;
        if (!clip(ad - DEPTH_TOL, dd)) return;
        const lo = lim[0], hi = lim[1];
        if (!counts(lo, hi)) return;
        const loops = groups[gi].loops;
        const ts = [lo, hi];
        for (const L of loops) {
          for (let k = 0, m = L.length / 2; k < m; k++) {
            const k2 = (k + 1) % m;
            const x1 = L[2 * k], y1 = L[2 * k + 1], sx = L[2 * k2] - x1, sy = L[2 * k2 + 1] - y1;
            const den = dx * sy - dy * sx;
            if (Math.abs(den) < 1e-12 * len) continue;
            const t = ((x1 - ax) * sy - (y1 - ay) * sx) / den;
            const u = ((x1 - ax) * dy - (y1 - ay) * dx) / den;
            if (t > lo && t < hi && u >= 0 && u <= 1) ts.push(t);
          }
        }
        ts.sort((p, q) => p - q);
        for (let k = 0; k + 1 < ts.length; k++) {
          if (!counts(ts[k], ts[k + 1])) continue;
          const tm = (ts[k] + ts[k + 1]) / 2;
          if (insideCap(loops, ax + dx * tm, ay + dy * tm)) iv.push(ts[k], ts[k + 1]);
        }
      });

      if (!iv.length) { visible.push(ax, ay, bx, by); return; }
      const pairs = [];
      for (let k = 0; k < iv.length; k += 2) pairs.push([iv[k], iv[k + 1]]);
      pairs.sort((p, q) => p[0] - q[0]);
      const gap = GAP / len, merged = [pairs[0].slice()];
      for (let k = 1; k < pairs.length; k++) {
        const last = merged[merged.length - 1];
        if (pairs[k][0] <= last[1] + gap) { if (pairs[k][1] > last[1]) last[1] = pairs[k][1]; }
        else merged.push(pairs[k].slice());
      }
      // Trecho oculto curto demais vira visível, exceto quando cobre a aresta inteira
      // (aresta curta, como o lado de um furo pequeno tesselado, toda atrás de outra peça).
      const kept = merged.filter(([a, b]) => (b - a) * len >= MIN_HIDDEN || (a <= whole && b >= 1 - whole));
      const emit = (out, t0, t1) => {
        if ((t1 - t0) * len > TOL * 1e-3) out.push(ax + dx * t0, ay + dy * t0, ax + dx * t1, ay + dy * t1);
      };
      let cur = 0;
      for (const [a, b] of kept) {
        emit(visible, cur, a);
        emit(hidden, a, b);
        cur = b;
      }
      emit(visible, cur, 1);
    }
  }

  // Dentro de alguma curva, em número ímpar de cruzamentos, e a mais de IN_TOL de qualquer contorno.
  function insideCap(loops, x, y) {
    let inside = false;
    for (const L of loops) {
      for (let k = 0, m = L.length / 2; k < m; k++) {
        const k2 = (k + 1) % m;
        const x1 = L[2 * k], y1 = L[2 * k + 1], x2 = L[2 * k2], y2 = L[2 * k2 + 1];
        const sx = x2 - x1, sy = y2 - y1, sl2 = sx * sx + sy * sy;
        const t = sl2 ? Math.max(0, Math.min(1, ((x - x1) * sx + (y - y1) * sy) / sl2)) : 0;
        if (Math.hypot(x - (x1 + sx * t), y - (y1 + sy * t)) <= IN_TOL) return false;
        if ((y1 > y) !== (y2 > y) && x < x1 + (y - y1) * sx / sy) inside = !inside;
      }
    }
    return inside;
  }

  // Parte de `segs` ([x1,y1,x2,y2,...]) que não é coberta por colineares de `against`
  // ([x1,y1,x2,y2,...]); com `onlyEarlier`, só os de índice menor no mesmo vetor (une duplicados).
  function subtractCollinear(segs, against, onlyEarlier) {
    const nv = against.length / 4;
    if (!nv || !segs.length) return segs;
    const boxes = new Float64Array(nv * 4);
    for (let i = 0; i < nv; i++) {
      const o = 4 * i;
      boxes[o] = Math.min(against[o], against[o + 2]); boxes[o + 1] = Math.min(against[o + 1], against[o + 3]);
      boxes[o + 2] = Math.max(against[o], against[o + 2]); boxes[o + 3] = Math.max(against[o + 1], against[o + 3]);
    }
    const grid = new Grid(boxes, nv, nv / 2);
    const out = [];
    for (let h = 0; h < segs.length; h += 4) {
      const ax = segs[h], ay = segs[h + 1], bx = segs[h + 2], by = segs[h + 3];
      const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
      const cover = [];
      grid.forEach(Math.min(ax, bx) - IN_TOL, Math.min(ay, by) - IN_TOL, Math.max(ax, bx) + IN_TOL, Math.max(ay, by) + IN_TOL, (i) => {
        if (onlyEarlier && i >= h / 4) return;
        const o = 4 * i;
        const p1 = ((against[o] - ax) * dx + (against[o + 1] - ay) * dy) / len;
        const p2 = ((against[o + 2] - ax) * dx + (against[o + 3] - ay) * dy) / len;
        const q1 = Math.abs((against[o] - ax) * dy - (against[o + 1] - ay) * dx) / len;
        const q2 = Math.abs((against[o + 2] - ax) * dy - (against[o + 3] - ay) * dx) / len;
        if (q1 > IN_TOL || q2 > IN_TOL) return;
        const lo = Math.max(0, Math.min(p1, p2)), hi = Math.min(len, Math.max(p1, p2));
        // Vizinho que só toca na ponta (polígono de lados curtos) dá sobreposição ~0 por arredondamento: ignora.
        if (hi - lo > TOL * 1e-3) cover.push([lo, hi]);
      });
      cover.sort((p, q) => p[0] - q[0]);
      let cur = 0;
      // Sobras curtas da subtração são descartadas; o segmento inteiro (não coberto) fica mesmo se for curto.
      const emit = (a, b) => {
        if (b - a >= MIN_HIDDEN || (a <= 0 && b >= len)) out.push(ax + dx * a / len, ay + dy * a / len, ax + dx * b / len, ay + dy * b / len);
      };
      for (const [lo, hi] of cover) {
        if (lo > cur) emit(cur, lo);
        if (hi > cur) cur = hi;
      }
      emit(cur, len);
    }
    return out;
  }

  return { addMesh, addCap, resolve, get triangleCount() { return tris.count; } };
}
