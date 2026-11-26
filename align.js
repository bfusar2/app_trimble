// Alinha o espaço do IFC (metros, Z para cima) com o espaço do Visualizador 3D.
//
// Modelo:  viewer = R(theta) * (s * ifc) + t
//   s     : só potência de 10 (1 = visualizador em metros, 1000 = milímetros).
//           NÃO é estimado de forma contínua: as caixas do visualizador têm folga
//           e um erro de poucos % vira quilômetros em coordenadas UTM.
//   theta : rotação em torno de Z (modelo georreferenciado/girado)
//   t     : deslocamento

const median = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : NaN;
};
const center = (b) => [0, 1, 2].map((k) => (b.min[k] + b.max[k]) / 2);
const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);

/**
 * pairs: [{ ifc: {min,max}, v: {min,max} }] — mesmo objeto nos dois espaços.
 * Retorna { s, theta, thetaDeg, t, shift, n, total, residual, ifcBounds,
 *           toIfcPoint, toIfcDir, toViewerPoint, toViewerDir }.
 * shift: deslocamento em metros no espaço do visualizador (viewer_m = R(theta) * ifc_m + shift).
 * residual: erro mediano de posição, em metros.
 */
export function fitAlignment(pairs) {
  if (!pairs.length) throw new Error("sem pares");
  if (pairs.length < 3) throw new Error(`poucos objetos coerentes (${pairs.length}/${pairs.length})`);

  const ifcCenters = pairs.map((p) => center(p.ifc));
  const vCenters = pairs.map((p) => center(p.v));

  // 1) Unidade: potência de 10 mais próxima da razão das distâncias entre centros.
  // Distâncias entre centros são invariantes à rotação (diagonais de AABB aumentam até √2 ao girar).
  const ratios = [];
  for (let i = 0; i < pairs.length; i++)
    for (let j = i + 1; j < pairs.length; j++) {
      const dIfc = dist(ifcCenters[i], ifcCenters[j]);
      const dV = dist(vCenters[i], vCenters[j]);
      if (dIfc > 1e-6 && dV > 0) ratios.push(dV / dIfc);
    }
  if (!ratios.length) throw new Error("referências coincidentes: não é possível verificar a unidade");
  const ratio = median(ratios);
  const exp = Math.log10(ratio);
  // Razão longe de qualquer potência de 10 (ex.: 30x) = unidade desconhecida ou pares errados.
  if (!Number.isFinite(exp) || Math.abs(exp - Math.round(exp)) > 0.15)
    throw new Error(`escala incoerente (razão ${ratio})`);
  const s = Math.pow(10, Math.round(exp));

  const A = ifcCenters.map((c) => c.map((x) => x * s));
  const B = vCenters;

  // 2) Rotação em Z + deslocamento, ajustando só os centros (a folga das caixas é simétrica).
  let keep = pairs.map(() => true);
  let theta = 0;
  let t = [0, 0, 0];
  let errs = [];

  const fit = (useRotation) => {
    const idx = keep.flatMap((k, i) => (k ? [i] : []));
    const mean = (arr, k) => idx.reduce((sum, i) => sum + arr[i][k], 0) / idx.length;
    const ax = mean(A, 0), ay = mean(A, 1), bx = mean(B, 0), by = mean(B, 1);
    theta = 0;
    if (useRotation && idx.length >= 2) {
      let dot = 0, crs = 0, sxx = 0;
      for (const i of idx) {
        const px = A[i][0] - ax, py = A[i][1] - ay, qx = B[i][0] - bx, qy = B[i][1] - by;
        sxx += px * px + py * py;
        dot += px * qx + py * qy;
        crs += px * qy - py * qx;
      }
      if (sxx < 1e-8 * s * s) throw new Error("referências sem separação horizontal para verificar rotação");
      theta = Math.atan2(crs, dot);
    }
    const c = Math.cos(theta), sn = Math.sin(theta);
    t = [bx - (c * ax - sn * ay), by - (sn * ax + c * ay), median(idx.map((i) => B[i][2] - A[i][2]))];
    const rot = (a) => [c * a[0] - sn * a[1] + t[0], sn * a[0] + c * a[1] + t[1], a[2] + t[2]];
    errs = A.map((a, i) => Math.hypot(...rot(a).map((v, k) => v - B[i][k])));
  };

  for (let iter = 0; iter < 3; iter++) {
    fit(true);
    const thr = Math.max(3 * median(errs), 0.05 * s);
    const nextKeep = errs.map((e) => e <= thr);
    if (nextKeep.filter(Boolean).length < 3) break;
    keep = nextKeep;
  }
  fit(true);

  // Rotação muito pequena sem ganho real de ajuste é ruído: usa só deslocamento.
  if (Math.abs(theta) < (0.3 * Math.PI) / 180) {
    const inlierMedian = () => median(errs.filter((_, i) => keep[i]));
    const rotMedian = inlierMedian();
    fit(false);
    if (inlierMedian() > Math.max(rotMedian * 1.5, 0.01 * s)) fit(true);
  }

  const used = keep.filter(Boolean).length;
  if (used < 3) throw new Error(`poucos objetos coerentes (${used}/${pairs.length})`);
  if (![theta, ...t].every(Number.isFinite)) throw new Error("parâmetros inválidos");

  const c = Math.cos(theta), sn = Math.sin(theta);
  const shift = t.map((v) => v / s);
  const ifcBounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (const p of pairs)
    for (let k = 0; k < 3; k++) {
      ifcBounds.min[k] = Math.min(ifcBounds.min[k], p.ifc.min[k]);
      ifcBounds.max[k] = Math.max(ifcBounds.max[k], p.ifc.max[k]);
    }

  return {
    s,
    theta,
    thetaDeg: (theta * 180) / Math.PI,
    t,
    shift,
    n: used,
    total: pairs.length,
    residual: median(errs) / s,
    ifcBounds,
    // ponto no visualizador (mesma unidade das caixas) -> IFC (m)
    toIfcPoint: (p) => {
      const x = p[0] - t[0], y = p[1] - t[1], z = p[2] - t[2];
      return [(c * x + sn * y) / s, (-sn * x + c * y) / s, z / s];
    },
    // direção no visualizador -> IFC (só rotação inversa)
    toIfcDir: (d) => [c * d[0] + sn * d[1], -sn * d[0] + c * d[1], d[2]],
    // ponto no IFC (m) -> visualizador (m)
    toViewerPoint: (p) => [c * p[0] - sn * p[1] + shift[0], sn * p[0] + c * p[1] + shift[1], p[2] + shift[2]],
    // direção no IFC -> visualizador (só rotação)
    toViewerDir: (d) => [c * d[0] - sn * d[1], sn * d[0] + c * d[1], d[2]],
  };
}

/**
 * Converte um plano no referencial do visualizador (m) para o espaço do IFC (m),
 * mantendo a projeção 2D (u, v + offset2d) no referencial comum do visualizador.
 */
export function alignPlane(plane, calib) {
  if (!calib) return plane;
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return {
    point: calib.toIfcPoint(plane.point.map((x) => x * calib.s)),
    normal: calib.toIfcDir(plane.normal),
    u: calib.toIfcDir(plane.u),
    v: calib.toIfcDir(plane.v),
    offset2d: [dot(calib.shift, plane.u), dot(calib.shift, plane.v)],
  };
}
