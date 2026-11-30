/**
 * Procedural anatomical brain signed distance function (SDF) — MIT-clean, zero
 * external meshes. Shared by both @brainpick/brain-view and @brainpick/webui.
 *
 * Coordinate space (natural units):
 *   x = left(-)/right(+), y = inferior(-)/superior(+), z = posterior(-)/anterior(+)
 *   sdf(x,y,z) < 0 inside, > 0 outside.
 */
import type { Vec3 } from './types';

function sdEllipsoid(px: number, py: number, pz: number, rx: number, ry: number, rz: number): number {
  const k0 = Math.hypot(px / rx, py / ry, pz / rz);
  if (k0 < 1e-6) return -Math.min(rx, ry, rz);
  const k1 = Math.hypot(px / (rx * rx), py / (ry * ry), pz / (rz * rz));
  return (k0 * (k0 - 1)) / k1;
}

function sdCapsule(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  r: number,
): number {
  const pax = px - ax, pay = py - ay, paz = pz - az;
  const bax = bx - ax, bay = by - ay, baz = bz - az;
  const baLen2 = bax * bax + bay * bay + baz * baz;
  const h = baLen2 === 0 ? 0 : Math.min(1, Math.max(0, (pax * bax + pay * bay + paz * baz) / baLen2));
  const dx = pax - bax * h, dy = pay - bay * h, dz = paz - baz * h;
  return Math.hypot(dx, dy, dz) - r;
}

function smin(a: number, b: number, k: number): number {
  const h = Math.min(1, Math.max(0, 0.5 + (0.5 * (b - a)) / k));
  return b + h * (a - b) - k * h * (1 - h);
}

function smax(a: number, b: number, k: number): number {
  return -smin(-a, -b, k);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

const HEMI_OFFSET_X = 0.19;
const HEMI = { rx: 0.46, ry: 0.62, rz: 0.95, cy: 0.12, cz: 0.06 } as const;
const TEMPORAL = { dx: 0.42, cy: -0.16, cz: 0.08, rx: 0.26, ry: 0.3, rz: 0.52 } as const;
const CEREBELLUM = { cx: 0, cy: -0.52, cz: -0.62, rx: 0.5, ry: 0.3, rz: 0.42 } as const;
const STEM = { ax: 0, ay: -0.26, az: -0.16, bx: 0, by: -0.92, bz: -0.02, r: 0.12 } as const;
const FISSURE = { cy: 0.62, az: -0.5, bz: 0.66, r: 0.11 } as const;

const K_HEMI = 0.16;
const K_TEMPORAL = 0.14;
const K_STEM = 0.1;
const K_JOIN = 0.13;
const K_FISSURE = 0.06;

function hemisphere(x: number, y: number, z: number, side: number): number {
  const px = x - side * HEMI_OFFSET_X;
  const py = y - HEMI.cy;
  const pz = z - HEMI.cz;
  const t = smoothstep(-0.9, 0.24, z);
  const rx = HEMI.rx * (0.72 + 0.28 * t);
  const ry = HEMI.ry * (0.9 + 0.1 * t);
  return sdEllipsoid(px, py, pz, rx, ry, HEMI.rz);
}

/** Signed distance to the anatomical brain silhouette. Negative inside. */
export function sdf(x: number, y: number, z: number): number {
  const yc = y < HEMI.cy ? HEMI.cy + (y - HEMI.cy) * 0.82 : y;
  let cerebrum = smin(hemisphere(x, yc, z, -1), hemisphere(x, yc, z, 1), K_HEMI);

  const tempL = sdEllipsoid(x + TEMPORAL.dx, yc - TEMPORAL.cy, z - TEMPORAL.cz, TEMPORAL.rx, TEMPORAL.ry, TEMPORAL.rz);
  const tempR = sdEllipsoid(x - TEMPORAL.dx, yc - TEMPORAL.cy, z - TEMPORAL.cz, TEMPORAL.rx, TEMPORAL.ry, TEMPORAL.rz);
  cerebrum = smin(cerebrum, smin(tempL, tempR, K_TEMPORAL), K_TEMPORAL);

  const fissure = sdCapsule(x, y - FISSURE.cy, z, 0, 0, FISSURE.az, 0, 0, FISSURE.bz, FISSURE.r);
  cerebrum = smax(cerebrum, -fissure, K_FISSURE);

  const cerebellum = sdEllipsoid(x - CEREBELLUM.cx, y - CEREBELLUM.cy, z - CEREBELLUM.cz, CEREBELLUM.rx, CEREBELLUM.ry, CEREBELLUM.rz);
  const stem = sdCapsule(x, y, z, STEM.ax, STEM.ay, STEM.az, STEM.bx, STEM.by, STEM.bz, STEM.r);
  const lower = smin(cerebellum, stem, K_STEM);
  return smin(cerebrum, lower, K_JOIN);
}

/** Numerical outward unit normal of the brain SDF. */
export function gradient(p: Vec3, eps = 0.004): Vec3 {
  const [x, y, z] = p;
  const gx = sdf(x + eps, y, z) - sdf(x - eps, y, z);
  const gy = sdf(x, y + eps, z) - sdf(x, y - eps, z);
  const gz = sdf(x, y, z + eps) - sdf(x, y, z - eps);
  const len = Math.hypot(gx, gy, gz);
  if (len < 1e-8) return [0, 1, 0];
  return [gx / len, gy / len, gz / len];
}

export const bounds = {
  min: [-0.85, -1.08, -1.12] as Vec3,
  max: [0.85, 0.85, 1.12] as Vec3,
} as const;

/** Anatomical lobe anchor points inside the brain SDF (for community placement). */
export const LOBE_SEEDS: readonly Vec3[] = [
  [-0.26, 0.24, 0.56],  // Left frontal
  [0.26, 0.24, 0.56],   // Right frontal
  [-0.32, 0.34, -0.05], // Left parietal
  [0.32, 0.34, -0.05],  // Right parietal
  [-0.44, -0.08, 0.08], // Left temporal
  [0.44, -0.08, 0.08],  // Right temporal
  [-0.22, 0.06, -0.66], // Left occipital
  [0.22, 0.06, -0.66],  // Right occipital
  [0.0, -0.46, -0.58],  // Cerebellum
  [0.0, 0.16, 0.05],    // Limbic core
] as const;

/**
 * Deterministic 3D cortical fold (gyri/sulci) relief function returning [-1, 1].
 * Stronger meandering ridges on the cerebral cortex, fine horizontal folia on
 * the cerebellum, smooth on the brainstem.
 */
export function corticalFold(x: number, y: number, z: number): { fold: number; region: number } {
  const isStem = y < -0.45 && z > -0.32 && Math.abs(x) < 0.24;
  if (isStem) return { fold: 0, region: 2 };

  const isCerebellum = y < -0.28 && z < -0.22;
  if (isCerebellum) {
    // Fine horizontal cerebellar folia
    const folia = Math.sin(y * 34.0 + Math.sin(x * 7.0) * 1.1 + z * 5.0);
    return { fold: folia * 0.55, region: 1 };
  }

  // Domain-warped trigonometric ridges mimic organic cortical gyri/sulci cheaply & deterministically
  const wx = x * 7.4 + Math.sin(z * 5.8 + y * 3.1) * 0.85;
  const wy = y * 7.4 + Math.cos(x * 6.2 - z * 4.5) * 0.85;
  const wz = z * 6.8 + Math.sin(y * 6.5 + x * 4.2) * 0.85;

  const ridge1 = Math.sin(wx + Math.cos(wy * 1.15)) * Math.cos(wz - Math.sin(wx * 0.75));
  const ridge2 = Math.sin(wy * 1.65 - wz * 1.35 + Math.cos(wx * 1.25));
  // Soften along the very midline longitudinal fissure so the groove stays crisp
  const midline = smoothstep(0.02, 0.16, Math.abs(x));
  const combined = (ridge1 * 0.65 + ridge2 * 0.35) * (0.35 + 0.65 * midline);
  return { fold: combined, region: 0 };
}

/** Deterministic PRNG (Mulberry32). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
