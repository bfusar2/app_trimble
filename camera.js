// Cálculo da câmera ortogonal alinhada ao plano da tesoura (espaço do visualizador, em metros).
// Não usa align.js porque tanto o plano quanto a câmera operam no espaço do visualizador.

const V = new URL(import.meta.url).search;
const { makeSectionPlane } = await import(`./section.js${V}`);

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const vec3 = (p) => {
  if (!p) return null;
  const arr = Array.isArray(p) ? p : [p.x, p.y, p.z];
  return arr.length >= 3 && arr.slice(0, 3).every(Number.isFinite) ? arr.slice(0, 3) : null;
};
const validQuat = (q) => q && [q.x, q.y, q.z, q.w].every(Number.isFinite);

/**
 * Converte matriz de rotação 3x3 com colunas [right, up, back] (det = +1)
 * para quaternion unitário { x, y, z, w } usando o método de Shepperd.
 */
export function matrixToQuaternion(right, up, back) {
  const m00 = right[0], m01 = up[0], m02 = back[0];
  const m10 = right[1], m11 = up[1], m12 = back[1];
  const m20 = right[2], m21 = up[2], m22 = back[2];
  const trace = m00 + m11 + m22;
  let x, y, z, w;
  if (trace > 0) {
    const s = 2 * Math.sqrt(trace + 1);
    w = 0.25 * s;
    x = (m21 - m12) / s;
    y = (m02 - m20) / s;
    z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  const len = Math.hypot(x, y, z, w) || 1;
  return { x: x / len, y: y / len, z: z / len, w: w / len };
}

/** Rotaciona um vetor 3D por um quaternion { x, y, z, w }. */
export function rotateVecByQuaternion(v, q) {
  const len = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  const qx = q.x / len, qy = q.y / len, qz = q.z / len, qw = q.w / len;
  const tx = 2 * (qy * v[2] - qz * v[1]);
  const ty = 2 * (qz * v[0] - qx * v[2]);
  const tz = 2 * (qx * v[1] - qy * v[0]);
  return [
    v[0] + qw * tx + (qy * tz - qz * ty),
    v[1] + qw * ty + (qz * tx - qx * tz),
    v[2] + qw * tz + (qx * ty - qy * tx),
  ];
}

/** Copia com segurança os campos relevantes de uma câmera retornada por getCamera(). */
export function cloneCamera(cam) {
  if (!cam || typeof cam !== "object") return null;
  const copy = {};
  const pos = vec3(cam.position);
  if (pos) copy.position = { x: pos[0], y: pos[1], z: pos[2] };
  if (validQuat(cam.quaternion)) {
    copy.quaternion = {
      x: cam.quaternion.x,
      y: cam.quaternion.y,
      z: cam.quaternion.z,
      w: cam.quaternion.w,
    };
  }
  if (Number.isFinite(cam.pitch)) copy.pitch = cam.pitch;
  if (Number.isFinite(cam.yaw)) copy.yaw = cam.yaw;
  if (typeof cam.projectionType === "string") copy.projectionType = cam.projectionType;
  if (Number.isFinite(cam.fieldOfView)) copy.fieldOfView = cam.fieldOfView;
  if (Number.isFinite(cam.orthoSize)) copy.orthoSize = cam.orthoSize;
  return copy;
}

/**
 * Calcula a câmera ortogonal posicionada de frente para o plano da tesoura.
 * - tcPlane: { positionX, positionY, positionZ (mm), directionX, directionY, directionZ }
 * - flip=false (padrão): observador em +normal olhando para -normal (sentido padrão da profundidade).
 * - flip=true: observador em -normal olhando para +normal.
 */
export function computeSectionCamera(tcPlane, currentCamera = null, { flip = false, anchor = null } = {}) {
  if (!tcPlane) throw new Error("Plano de corte ausente.");
  const point = [tcPlane.positionX / 1000, tcPlane.positionY / 1000, tcPlane.positionZ / 1000];
  const normal = [tcPlane.directionX, tcPlane.directionY, tcPlane.directionZ];
  const plane = makeSectionPlane(point, normal, { mirror: false });

  const n = plane.normal;
  const up = plane.v;
  const back = flip ? [-n[0], -n[1], -n[2]] : [n[0], n[1], n[2]];
  const right = norm(cross(up, back));
  const quaternion = matrixToQuaternion(right, up, back);

  let target;
  let distance;
  let orthoSize;

  if (anchor && vec3(anchor.target) && Number.isFinite(anchor.distance)) {
    target = vec3(anchor.target);
    distance = Math.max(anchor.distance, 1);
    orthoSize = Number.isFinite(anchor.orthoSize) && anchor.orthoSize > 0 ? anchor.orthoSize : null;
  } else {
    const camPos = vec3(currentCamera?.position);
    if (camPos) {
      const signedDist = (camPos[0] - point[0]) * n[0] + (camPos[1] - point[1]) * n[1] + (camPos[2] - point[2]) * n[2];
      const projOnPlane = [
        camPos[0] - signedDist * n[0],
        camPos[1] - signedDist * n[1],
        camPos[2] - signedDist * n[2],
      ];
      let resolved = false;
      if (validQuat(currentCamera?.quaternion)) {
        const fwd = rotateVecByQuaternion([0, 0, -1], currentCamera.quaternion);
        const denom = dot(fwd, n);
        if (Math.abs(denom) > 0.1) {
          const t = -signedDist / denom;
          if (t > 0.1 && t <= Math.max(Math.abs(signedDist) * 4, 200)) {
            target = [camPos[0] + fwd[0] * t, camPos[1] + fwd[1] * t, camPos[2] + fwd[2] * t];
            distance = t;
            resolved = true;
          }
        }
      }
      if (!resolved) {
        const lookAt = vec3(currentCamera?.lookAt);
        if (lookAt) {
          const ld = (lookAt[0] - point[0]) * n[0] + (lookAt[1] - point[1]) * n[1] + (lookAt[2] - point[2]) * n[2];
          target = [lookAt[0] - ld * n[0], lookAt[1] - ld * n[1], lookAt[2] - ld * n[2]];
          distance = Math.max(Math.hypot(camPos[0] - lookAt[0], camPos[1] - lookAt[1], camPos[2] - lookAt[2]), 1);
        } else {
          target = projOnPlane;
          distance = Math.max(Math.abs(signedDist), 10);
        }
      }
    } else {
      target = [...point];
      distance = 20;
    }
    distance = Math.max(distance, 1);
  }

  if (orthoSize == null) {
    if (Number.isFinite(currentCamera?.orthoSize) && currentCamera.orthoSize > 0) {
      orthoSize = currentCamera.orthoSize;
    } else if (
      Number.isFinite(currentCamera?.fieldOfView) &&
      currentCamera.fieldOfView > 0 &&
      currentCamera.fieldOfView < 179
    ) {
      orthoSize = Math.max(1, 2 * distance * Math.tan((currentCamera.fieldOfView * Math.PI) / 360));
    } else {
      orthoSize = Math.max(1, distance);
    }
  }

  const position = {
    x: target[0] + back[0] * distance,
    y: target[1] + back[1] * distance,
    z: target[2] + back[2] * distance,
  };

  return {
    camera: {
      position,
      quaternion,
      projectionType: "ortho",
      orthoSize,
    },
    meta: { target, distance, orthoSize, right, up, back, flip },
  };
}
