/**
 * Curved quadratic Bezier neural pathways for 3D brain mode.
 *
 * Instead of harsh straight 1px sticks cutting across the skull, each neural edge
 * gently arcs outward along the brain's cortical curvature while smoothly morphing
 * back to straight lines in 2D cosmos mode.
 */
import type { Vec3 } from './types';

export interface CurvedEdgePoint {
  cosmos: [number, number, number];
  brain: [number, number, number];
  /** Parameter t along the curve [0..1] for traveling synaptic pulses. */
  t: number;
}

/**
 * Compute an organic control point for a 3D neural arc between two brain positions.
 * Arcs gently outward away from the brain center proportional to chord length,
 * staying cleanly inside the cortex without piercing the shell.
 */
export function computeNeuralArcControl(a: Vec3, b: Vec3, archFactor = 0.22): [number, number, number] {
  const mx = (a[0] + b[0]) * 0.5;
  const my = (a[1] + b[1]) * 0.5;
  const mz = (a[2] + b[2]) * 0.5;
  const chord = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const mLen = Math.hypot(mx, my, mz);
  if (mLen < 1e-4) {
    return [mx, my + chord * archFactor * 0.5, mz];
  }
  const lift = chord * archFactor;
  return [
    mx + (mx / mLen) * lift,
    my + (my / mLen) * lift,
    mz + (mz / mLen) * lift,
  ];
}

/**
 * Sample a quadratic Bezier neural edge into `segments` line segments (each pair
 * of consecutive points forms a segment) for both 2D cosmos and 3D brain targets.
 */
export function sampleCurvedEdge(
  cosmosA: Vec3,
  cosmosB: Vec3,
  brainA: Vec3,
  brainB: Vec3,
  segments = 6,
  archFactor = 0.22,
): CurvedEdgePoint[] {
  const segs = Math.max(1, Math.floor(segments));
  const ctrl = computeNeuralArcControl(brainA, brainB, archFactor);
  const pts: CurvedEdgePoint[] = [];

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const omt = 1 - t;
    // Straight interpolation in 2D cosmos
    const cx = cosmosA[0] * omt + cosmosB[0] * t;
    const cy = cosmosA[1] * omt + cosmosB[1] * t;
    const cz = cosmosA[2] * omt + cosmosB[2] * t;
    // Quadratic Bezier in 3D brain
    const w0 = omt * omt;
    const w1 = 2 * omt * t;
    const w2 = t * t;
    const bx = w0 * brainA[0] + w1 * ctrl[0] + w2 * brainB[0];
    const by = w0 * brainA[1] + w1 * ctrl[1] + w2 * brainB[1];
    const bz = w0 * brainA[2] + w1 * ctrl[2] + w2 * brainB[2];
    pts.push({ cosmos: [cx, cy, cz], brain: [bx, by, bz], t });
  }
  return pts;
}
