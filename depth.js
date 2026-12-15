// Vista ortogonal dentro de uma faixa de profundidade, em metros.
// Extrai arestas, silhuetas e contornos nos limites. Esta etapa não remove linhas
// ocultas: com `raw: true` devolve cada segmento com a profundidade das pontas, para
// hidden.js separar o que está visível do que está atrás de outras faces.
// Diagonais entre triângulos coplanares são omitidas.

const EPS = 1e-7;
const WELD = 1e-5; // m (0,01 mm): tolerância para considerar dois vértices o mesmo ponto
const WELD_SQ = WELD * WELD;
const SLAB_MARGIN = EPS + 2 * WELD;
const CREASE_COS = Math.cos(Math.PI / 180);

function nextPow2(n) {
  let cap = 16;
  while (cap < n) cap *= 2;
  return cap;
}

/**
 * Faixa: 0 <= direction * dot(p - plane.point, plane.normal) <= depth.
 * depth: metros; direction: -1 ou 1; scale: 1000 para DXF em mm, 1 para m.
 * Acrescenta [u1,v1,u2,v2,...] em out e retorna o número de segmentos.
 * Profundidade zero não acrescenta vista: o corte original permanece separado.
 * raw: em vez de [u1,v1,u2,v2] unidos por reta, acrescenta [u1,v1,d1,u2,v2,d2] sem unir
 * trechos colineares; coordenadas e profundidade já multiplicadas por scale.
 */
export function projectMeshDepth(positions, indices, plane, { depth = 0, direction = -1, scale = 1000, raw = false } = {}, out = []) {
  if (!Number.isFinite(depth) || depth < 0) throw new Error("Profundidade deve ser um número maior ou igual a zero.");
  if (direction !== -1 && direction !== 1) throw new Error("Sentido da profundidade inválido.");
  if (!Number.isFinite(scale) || scale <= 0) throw new Error("Escala da vista inválida.");
  for (const key of ["point", "normal", "u", "v"])
    if (!plane?.[key] || plane[key].length !== 3 || !plane[key].every(Number.isFinite))
      throw new Error("Plano da vista inválido.");
  if (plane.offset2d != null && (plane.offset2d.length !== 2 || !plane.offset2d.every(Number.isFinite)))
    throw new Error("Plano da vista inválido.");
  const ox = plane.offset2d?.[0] || 0, oy = plane.offset2d?.[1] || 0;
  if (Math.abs(Math.hypot(...plane.normal) - 1) > 1e-6) throw new Error("Normal da vista deve ser unitária.");
  if (!depth) return 0;
  if (positions.length % 3 || indices.length % 3) throw new Error("Malha da vista inválida.");

  const nv = positions.length / 3;
  const px0 = plane.point[0], py0 = plane.point[1], pz0 = plane.point[2];
  const nx0 = plane.normal[0], ny0 = plane.normal[1], nz0 = plane.normal[2];
  const ux0 = plane.u[0], uy0 = plane.u[1], uz0 = plane.u[2];
  const vx0 = plane.v[0], vy0 = plane.v[1], vz0 = plane.v[2];

  // 1) Validação de vértices e cálculo de distância em TypedArray sem alocar objetos.
  const rawD = new Float64Array(nv);
  let minD = Infinity, maxD = -Infinity;
  for (let i = 0; i < nv; i++) {
    const off = 3 * i;
    const x = positions[off], y = positions[off + 1], z = positions[off + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new Error("Malha da vista contém coordenadas inválidas.");
    }
    const d = direction * ((x - px0) * nx0 + (y - py0) * ny0 + (z - pz0) * nz0);
    rawD[i] = d;
    if (d < minD) minD = d;
    if (d > maxD) maxD = d;
  }
  if (minD > depth + EPS || maxD < -EPS) return 0;

  // 2) Validação de índices e pré-filtro dos triângulos que podem tocar a faixa.
  const rawTris = indices.length / 3;
  const activeTris = new Int32Array(rawTris * 3);
  const usedVert = new Uint8Array(nv);
  let activeCount = 0;
  let activeVertRefs = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t], b = indices[t + 1], c = indices[t + 2];
    if (!Number.isInteger(a) || a < 0 || a >= nv ||
        !Number.isInteger(b) || b < 0 || b >= nv ||
        !Number.isInteger(c) || c < 0 || c >= nv) {
      throw new Error("Índice da malha inválido.");
    }
    const da = rawD[a], db = rawD[b], dc = rawD[c];
    const tMin = da < db ? (da < dc ? da : dc) : (db < dc ? db : dc);
    const tMax = da > db ? (da > dc ? da : dc) : (db > dc ? db : dc);
    if (tMax < -SLAB_MARGIN || tMin > depth + SLAB_MARGIN) continue;
    const dst = activeCount * 3;
    activeTris[dst] = a;
    activeTris[dst + 1] = b;
    activeTris[dst + 2] = c;
    activeCount++;
    if (!usedVert[a]) { usedVert[a] = 1; activeVertRefs++; }
    if (!usedVert[b]) { usedVert[b] = 1; activeVertRefs++; }
    if (!usedVert[c]) { usedVert[c] = 1; activeVertRefs++; }
  }
  if (!activeCount) return 0;

  // 3) Solda apenas os vértices ativos via tabela hash espacial em TypedArrays.
  const wx = new Float64Array(activeVertRefs);
  const wy = new Float64Array(activeVertRefs);
  const wz = new Float64Array(activeVertRefs);
  const wd = new Float64Array(activeVertRefs);
  const vertexIds = new Int32Array(nv);
  vertexIds.fill(-1);

  const hashCap = nextPow2(activeVertRefs * 2);
  const hashMask = hashCap - 1;
  const cellHead = new Int32Array(hashCap);
  cellHead.fill(-1);
  const cellNext = new Int32Array(activeVertRefs);
  let weldedCount = 0;

  for (let i = 0; i < nv; i++) {
    if (!usedVert[i]) continue;
    const off = 3 * i;
    const x = positions[off], y = positions[off + 1], z = positions[off + 2];
    const cx = Math.floor(x / WELD);
    const cy = Math.floor(y / WELD);
    const cz = Math.floor(z / WELD);

    let found = -1;
    search: for (let dx = -1; dx <= 1; dx++) {
      const hx = Math.imul(cx + dx, 73856093);
      for (let dy = -1; dy <= 1; dy++) {
        const hxy = hx ^ Math.imul(cy + dy, 19349663);
        for (let dz = -1; dz <= 1; dz++) {
          const h = (hxy ^ Math.imul(cz + dz, 83492791)) & hashMask;
          for (let id = cellHead[h]; id !== -1; id = cellNext[id]) {
            const ddx = wx[id] - x, ddy = wy[id] - y, ddz = wz[id] - z;
            if (ddx * ddx + ddy * ddy + ddz * ddz <= WELD_SQ) {
              found = id;
              break search;
            }
          }
        }
      }
    }
    if (found !== -1) {
      vertexIds[i] = found;
    } else {
      const id = weldedCount++;
      wx[id] = x; wy[id] = y; wz[id] = z; wd[id] = rawD[i];
      vertexIds[i] = id;
      const h = (Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663) ^ Math.imul(cz, 83492791)) & hashMask;
      cellNext[id] = cellHead[h];
      cellHead[h] = id;
    }
  }

  // 4) Triângulos válidos após solda e tabela hash de arestas em TypedArrays.
  const triIdx = new Int32Array(activeCount * 3);
  const triNorm = new Float64Array(activeCount * 3);
  let validTris = 0;

  const edgeCap = nextPow2(activeCount * 4);
  const edgeMask = edgeCap - 1;
  const edgeLo = new Int32Array(edgeCap);
  edgeLo.fill(-1);
  const edgeHi = new Int32Array(edgeCap);
  const edgeFirstTri = new Int32Array(edgeCap);
  const edgeState = new Uint8Array(edgeCap); // 0=vazio, 1=1 face, 2=coplanar, 3=aresta destacada
  let nonManifold = null;

  const isFeaturePair = (ta, tb) => {
    const oa = 3 * ta, ob = 3 * tb;
    const ax = triNorm[oa], ay = triNorm[oa + 1], az = triNorm[oa + 2];
    const bx = triNorm[ob], by = triNorm[ob + 1], bz = triNorm[ob + 2];
    const alignment = Math.abs(ax * bx + ay * by + az * bz);
    // Coplanares nunca geram diagonal, mesmo com winding invertido.
    if (alignment > 1 - 1e-8) return false;
    const fa = ax * nx0 + ay * ny0 + az * nz0;
    const fb = bx * nx0 + by * ny0 + bz * nz0;
    return alignment < CREASE_COS || fa * fb <= 0;
  };

  const addEdge = (v0, v1, triId) => {
    const lo = v0 < v1 ? v0 : v1;
    const hi = v0 < v1 ? v1 : v0;
    let h = (Math.imul(lo, 73856093) ^ Math.imul(hi, 19349663)) & edgeMask;
    while (true) {
      const eLo = edgeLo[h];
      if (eLo === -1) {
        edgeLo[h] = lo;
        edgeHi[h] = hi;
        edgeFirstTri[h] = triId;
        edgeState[h] = 1;
        return;
      }
      if (eLo === lo && edgeHi[h] === hi) {
        const st = edgeState[h];
        if (st === 3) return;
        const first = edgeFirstTri[h];
        if (st === 1) {
          edgeState[h] = isFeaturePair(first, triId) ? 3 : 2;
          return;
        }
        if (isFeaturePair(first, triId)) {
          edgeState[h] = 3;
          nonManifold?.delete(h);
          return;
        }
        let list = nonManifold?.get(h);
        if (list) {
          for (let k = 0; k < list.length; k++) {
            if (isFeaturePair(list[k], triId)) {
              edgeState[h] = 3;
              nonManifold.delete(h);
              return;
            }
          }
        } else {
          if (!nonManifold) nonManifold = new Map();
          list = [];
          nonManifold.set(h, list);
        }
        list.push(triId);
        return;
      }
      h = (h + 1) & edgeMask;
    }
  };

  for (let t = 0; t < activeCount; t++) {
    const src = 3 * t;
    const a = vertexIds[activeTris[src]];
    const b = vertexIds[activeTris[src + 1]];
    const c = vertexIds[activeTris[src + 2]];
    if (a === b || b === c || a === c) continue;

    const abx = wx[b] - wx[a], aby = wy[b] - wy[a], abz = wz[b] - wz[a];
    const acx = wx[c] - wx[a], acy = wy[c] - wy[a], acz = wz[c] - wz[a];
    const cx = aby * acz - abz * acy;
    const cy = abz * acx - abx * acz;
    const cz = abx * acy - aby * acx;
    const len = Math.hypot(cx, cy, cz);
    if (len < EPS * EPS) continue;

    const triId = validTris++;
    const dst = 3 * triId;
    triIdx[dst] = a;
    triIdx[dst + 1] = b;
    triIdx[dst + 2] = c;
    triNorm[dst] = cx / len;
    triNorm[dst + 1] = cy / len;
    triNorm[dst + 2] = cz / len;

    addEdge(a, b, triId);
    addEdge(b, c, triId);
    addEdge(c, a, triId);
  }

  // 5) Projeção e deduplicação de segmentos.
  const seen = new Set();
  const projected = [];

  const emitCoords = (ax, ay, az, bx, by, bz) => {
    const pau = ax * ux0 + ay * uy0 + az * uz0;
    const pav = ax * vx0 + ay * vy0 + az * vz0;
    const pbu = bx * ux0 + by * uy0 + bz * uz0;
    const pbv = bx * vx0 + by * vy0 + bz * vz0;
    if (Math.hypot(pau - pbu, pav - pbv) <= EPS) return;
    const kax = Math.round(pau / EPS), kay = Math.round(pav / EPS);
    const kbx = Math.round(pbu / EPS), kby = Math.round(pbv / EPS);
    let ka = `${kax},${kay}`, kb = `${kbx},${kby}`;
    let pad = 0, pbd = 0;
    if (raw) {
      // Arestas de alturas diferentes que se sobrepõem na projeção são segmentos distintos.
      pad = direction * ((ax - px0) * nx0 + (ay - py0) * ny0 + (az - pz0) * nz0);
      pbd = direction * ((bx - px0) * nx0 + (by - py0) * ny0 + (bz - pz0) * nz0);
      ka += `,${Math.round(pad / WELD)}`; kb += `,${Math.round(pbd / WELD)}`;
    }
    const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (raw) projected.push(pau, pav, pad, pbu, pbv, pbd);
    else projected.push(pau, pav, pbu, pbv);
  };

  const clipEdge = (a, b) => {
    const da = wd[a], db = wd[b];
    let t0 = 0, t1 = 1;
    const dd = db - da;
    if (Math.abs(dd) <= EPS) {
      if (da < -EPS || da > depth + EPS) return;
    } else {
      const ta = -da / dd, tb = (depth - da) / dd;
      t0 = ta < tb ? ta : tb;
      t1 = ta > tb ? ta : tb;
      if (t0 < 0) t0 = 0;
      if (t1 > 1) t1 = 1;
      if (t1 < t0) return;
    }
    const ax = wx[a], ay = wy[a], az = wz[a];
    const dx = wx[b] - ax, dy = wy[b] - ay, dz = wz[b] - az;
    emitCoords(ax + dx * t0, ay + dy * t0, az + dz * t0, ax + dx * t1, ay + dy * t1, az + dz * t1);
  };

  for (let h = 0; h < edgeCap; h++) {
    const st = edgeState[h];
    if (st === 1 || st === 3) clipEdge(edgeLo[h], edgeHi[h]);
  }

  // 6) Fecha contornos nos limites 0 e depth mesmo sem vértice dentro da faixa.
  const vids = [0, 0, 0];
  const ds = [0, 0, 0];
  for (let t = 0; t < validTris; t++) {
    const off = 3 * t;
    vids[0] = triIdx[off];
    vids[1] = triIdx[off + 1];
    vids[2] = triIdx[off + 2];
    const d0 = wd[vids[0]], d1 = wd[vids[1]], d2 = wd[vids[2]];

    for (let b = 0; b < 2; b++) {
      const boundary = b === 0 ? 0 : depth;
      ds[0] = d0 - boundary;
      ds[1] = d1 - boundary;
      ds[2] = d2 - boundary;
      if (Math.abs(ds[0]) <= EPS && Math.abs(ds[1]) <= EPS && Math.abs(ds[2]) <= EPS) continue;
      if ((ds[0] > EPS && ds[1] > EPS && ds[2] > EPS) || (ds[0] < -EPS && ds[1] < -EPS && ds[2] < -EPS)) continue;

      let pCount = 0;
      let q0x = 0, q0y = 0, q0z = 0, k0x = 0, k0y = 0, k0z = 0;
      let q1x = 0, q1y = 0, q1z = 0;

      for (let i = 0; i < 3; i++) {
        const j = i === 2 ? 0 : i + 1;
        const vi = vids[i], vj = vids[j];
        if (Math.abs(ds[i]) <= EPS) {
          const px = wx[vi], py = wy[vi], pz = wz[vi];
          const kx = Math.round(px / EPS), ky = Math.round(py / EPS), kz = Math.round(pz / EPS);
          if (pCount === 0) {
            q0x = px; q0y = py; q0z = pz; k0x = kx; k0y = ky; k0z = kz; pCount = 1;
          } else if (pCount === 1 && (kx !== k0x || ky !== k0y || kz !== k0z)) {
            q1x = px; q1y = py; q1z = pz; pCount = 2;
          }
        }
        if ((ds[i] < -EPS && ds[j] > EPS) || (ds[i] > EPS && ds[j] < -EPS)) {
          const k = ds[i] / (ds[i] - ds[j]);
          const px = wx[vi] + (wx[vj] - wx[vi]) * k;
          const py = wy[vi] + (wy[vj] - wy[vi]) * k;
          const pz = wz[vi] + (wz[vj] - wz[vi]) * k;
          const kx = Math.round(px / EPS), ky = Math.round(py / EPS), kz = Math.round(pz / EPS);
          if (pCount === 0) {
            q0x = px; q0y = py; q0z = pz; k0x = kx; k0y = ky; k0z = kz; pCount = 1;
          } else if (pCount === 1 && (kx !== k0x || ky !== k0y || kz !== k0z)) {
            q1x = px; q1y = py; q1z = pz; pCount = 2;
          }
        }
      }
      if (pCount === 2) emitCoords(q0x, q0y, q0z, q1x, q1y, q1z);
    }
  }

  if (raw) {
    for (let i = 0; i < projected.length; i += 6) {
      out.push(
        (projected[i] + ox) * scale, (projected[i + 1] + oy) * scale, projected[i + 2] * scale,
        (projected[i + 3] + ox) * scale, (projected[i + 4] + oy) * scale, projected[i + 5] * scale,
      );
    }
    return projected.length / 6;
  }

  // 7) Une intervalos colineares para não duplicar contornos das duas bordas da faixa.
  const lines = new Map();
  for (let i = 0; i < projected.length; i += 4) {
    const ax = projected[i], ay = projected[i + 1];
    const bx = projected[i + 2], by = projected[i + 3];
    const dx = bx - ax, dy = by - ay, length = Math.hypot(dx, dy);
    let ux = dx / length, uy = dy / length;
    if (ux < -EPS || (Math.abs(ux) <= EPS && uy < 0)) { ux = -ux; uy = -uy; }
    const c = -uy * ax + ux * ay;
    const key = `${Math.round(ux / 1e-6)},${Math.round(uy / 1e-6)},${Math.round(c / 1e-6)}`;
    let bucket = lines.get(key);
    if (!bucket) { bucket = []; lines.set(key, bucket); }
    let line = null;
    for (let k = 0; k < bucket.length; k++) {
      const l = bucket[k];
      if (Math.abs(-l.uy * (ax - l.ax) + l.ux * (ay - l.ay)) <= EPS &&
          Math.abs(-l.uy * (bx - l.ax) + l.ux * (by - l.ay)) <= EPS) {
        line = l;
        break;
      }
    }
    if (!line) {
      line = { ax, ay, ux, uy, intervals: [] };
      bucket.push(line);
    }
    const ta = (ax - line.ax) * line.ux + (ay - line.ay) * line.uy;
    const tb = (bx - line.ax) * line.ux + (by - line.ay) * line.uy;
    line.intervals.push(ta < tb ? [ta, tb] : [tb, ta]);
  }

  let count = 0;
  for (const bucket of lines.values()) {
    for (const line of bucket) {
      const intervals = line.intervals.sort((a, b) => a[0] - b[0]);
      let curA = intervals[0][0], curB = intervals[0][1];
      for (let i = 1; i < intervals.length; i++) {
        const ia = intervals[i][0], ib = intervals[i][1];
        if (ia <= curB + EPS) {
          if (ib > curB) curB = ib;
        } else {
          out.push(
            (line.ax + line.ux * curA + ox) * scale, (line.ay + line.uy * curA + oy) * scale,
            (line.ax + line.ux * curB + ox) * scale, (line.ay + line.uy * curB + oy) * scale,
          );
          count++;
          curA = ia; curB = ib;
        }
      }
      out.push(
        (line.ax + line.ux * curA + ox) * scale, (line.ay + line.uy * curA + oy) * scale,
        (line.ax + line.ux * curB + ox) * scale, (line.ay + line.uy * curB + oy) * scale,
      );
      count++;
    }
  }
  return count;
}
