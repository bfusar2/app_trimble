import assert from "node:assert/strict";
import { computeSectionCamera, matrixToQuaternion, rotateVecByQuaternion, cloneCamera } from "../camera.js";

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
const nearVec = (a, b, tol = 1e-6) => a.every((v, i) => near(v, b[i], tol));

let checks = 0;
function check(name, cond, detail = "") {
  assert.ok(cond, `${name}${detail ? " — " + detail : ""}`);
  checks++;
  console.log("OK", name);
}

// 1) matrixToQuaternion: identidade e rotações de 180° (traço -1)
{
  const id = matrixToQuaternion([1, 0, 0], [0, 1, 0], [0, 0, 1]);
  check("Identidade gera quaternion [0,0,0,1]", nearVec([id.x, id.y, id.z, id.w], [0, 0, 0, 1]));
  for (const [label, r, u, b] of [
    ["180° em X", [1, 0, 0], [0, -1, 0], [0, 0, -1]],
    ["180° em Y", [-1, 0, 0], [0, 1, 0], [0, 0, -1]],
    ["180° em Z", [-1, 0, 0], [0, -1, 0], [0, 0, 1]],
  ]) {
    const q = matrixToQuaternion(r, u, b);
    check(`Quaternion 180° (${label}) preserva base`,
      nearVec(rotateVecByQuaternion([1, 0, 0], q), r) &&
      nearVec(rotateVecByQuaternion([0, 1, 0], q), u) &&
      nearVec(rotateVecByQuaternion([0, 0, 1], q), b));
  }
}

// 2) Planta, cortes verticais e inclinados — padrão (opção A: olha para -normal) e flip
const cases = [
  ["planta horizontal +Z", { positionX: 0, positionY: 0, positionZ: 1500, directionX: 0, directionY: 0, directionZ: 1 }],
  ["planta horizontal -Z", { positionX: 0, positionY: 0, positionZ: 1500, directionX: 0, directionY: 0, directionZ: -1 }],
  ["corte vertical X", { positionX: 2000, positionY: 0, positionZ: 0, directionX: 1, directionY: 0, directionZ: 0 }],
  ["corte vertical Y", { positionX: 0, positionY: 3000, positionZ: 0, directionX: 0, directionY: 1, directionZ: 0 }],
  ["corte vertical oblíquo", { positionX: 0, positionY: 0, positionZ: 0, directionX: 0.29, directionY: -0.96, directionZ: 0 }],
  ["corte inclinado 45°", { positionX: 0, positionY: 0, positionZ: 0, directionX: 0, directionY: Math.SQRT1_2, directionZ: Math.SQRT1_2 }],
  ["corte inclinado 3D", { positionX: 0, positionY: 0, positionZ: 0, directionX: 0.5, directionY: 0.5, directionZ: Math.SQRT1_2 }],
];

for (const [label, tcPlane] of cases) {
  const lenN = Math.hypot(tcPlane.directionX, tcPlane.directionY, tcPlane.directionZ);
  const n = [tcPlane.directionX / lenN, tcPlane.directionY / lenN, tcPlane.directionZ / lenN];
  for (const flip of [false, true]) {
    const { camera, meta } = computeSectionCamera(tcPlane, null, { flip });
    const q = camera.quaternion;
    const r = rotateVecByQuaternion([1, 0, 0], q);
    const u = rotateVecByQuaternion([0, 1, 0], q);
    const b = rotateVecByQuaternion([0, 0, 1], q);
    const fwd = rotateVecByQuaternion([0, 0, -1], q);
    const expectedFwd = flip ? n : [-n[0], -n[1], -n[2]];

    check(`${label} (${flip ? "invertido" : "padrão"}): ortogonalidade e det=+1`,
      nearVec(r, meta.right) && nearVec(u, meta.up) && nearVec(b, meta.back) &&
      near(dot(cross(r, u), b), 1));
    check(`${label} (${flip ? "invertido" : "padrão"}): câmera ortogonal olhando para ${flip ? "+normal" : "-normal"}`,
      camera.projectionType === "ortho" && nearVec(fwd, expectedFwd));

    if (Math.abs(n[2]) <= 0.9) {
      check(`${label} (${flip ? "invertido" : "padrão"}): cima aponta para +Z`, u[2] > 0);
    } else {
      check(`${label} (${flip ? "invertido" : "padrão"}): cima aponta para +Y`, u[1] > 0.9);
    }
  }
}

// 3) Alvo próximo à câmera quando o ponto da tesoura está distante (ex.: coordenadas UTM)
{
  const tcPlane = { positionX: 0, positionY: 0, positionZ: 450000, directionX: 0, directionY: 0, directionZ: 1 };
  const current = {
    position: { x: 734820, y: 7527210, z: 480 },
    quaternion: { x: 0, y: 0, z: 0, w: 1 }, // olha para -Z
    projectionType: "perspective",
    fieldOfView: 60,
  };
  const { camera, meta } = computeSectionCamera(tcPlane, current);
  check("Alvo fica sobre o plano próximo à câmera UTM (e não na origem)",
    near(meta.target[0], 734820) && near(meta.target[1], 7527210) && near(meta.target[2], 450) &&
    near(camera.position.z, 480) && near(meta.distance, 30));
  check("orthoSize estimado a partir de fieldOfView quando ausente",
    near(camera.orthoSize, 2 * 30 * Math.tan((60 * Math.PI) / 360)));
}

// 4) Preservação de orthoSize e flip em torno da mesma âncora
{
  const tcPlane = { positionX: 5000, positionY: 0, positionZ: 0, directionX: 1, directionY: 0, directionZ: 0 };
  const current = { position: { x: 25, y: 10, z: 3 }, projectionType: "ortho", orthoSize: 18 };
  const first = computeSectionCamera(tcPlane, current);
  check("orthoSize existente é preservado", first.camera.orthoSize === 18);
  const flipped = computeSectionCamera(tcPlane, current, { flip: true, anchor: first.meta });
  check("Inverter lado mantém alvo, distância e orthoSize",
    nearVec(flipped.meta.target, first.meta.target) &&
    near(flipped.camera.position.x, 5 - first.meta.distance) &&
    flipped.camera.orthoSize === 18);
}

// 5) cloneCamera preserva campos válidos sem vazar referências
{
  const orig = {
    position: { x: 1, y: 2, z: 3 },
    quaternion: { x: 0, y: 0, z: 0, w: 1 },
    projectionType: "perspective",
    fieldOfView: 45,
  };
  const copy = cloneCamera(orig);
  orig.position.x = 999;
  check("cloneCamera faz cópia independente", copy.position.x === 1 && copy.fieldOfView === 45 && copy.projectionType === "perspective");
}

console.log(`${checks} verificações de câmera passaram.`);
