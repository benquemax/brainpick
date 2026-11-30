/**
 * Fast, deterministic 3D anatomical brain + 2D cosmos layout engine.
 *
 * Maps node groups/communities onto anatomical lobes inside the brain SDF and
 * spreads nodes cleanly with deterministic spring relaxation so any BrainGraphData
 * renders immediately without requiring an offline layout pass.
 */
import { gradient, LOBE_SEEDS, mulberry32, sdf } from './sdf';
import type { BrainGraphData, Vec3 } from './types';

export interface ComputedLayout {
  cosmos: Float32Array;
  brain: Float32Array;
  groupIndex: Map<string, number>;
  degrees: Uint32Array;
}

export interface LayoutOptions {
  /** World scale for the 3D brain volume. Default 120. */
  brainScale?: number;
  /** World radius for the 2D cosmos layout. Default 180. */
  cosmosRadius?: number;
  /** Deterministic RNG seed. Default 42. */
  seed?: number;
}

/** Pull a point strictly inside the anatomical brain SDF with a comfortable inner margin. */
function containInBrain(p: [number, number, number], margin = 0.08): void {
  for (let k = 0; k < 6; k++) {
    const s = sdf(p[0], p[1], p[2]);
    if (s <= -margin) return;
    const g = gradient(p);
    const push = s + margin;
    p[0] -= g[0] * push;
    p[1] -= g[1] * push;
    p[2] -= g[2] * push;
  }
}

export function computeBrainLayout(graph: BrainGraphData, options: LayoutOptions = {}): ComputedLayout {
  const brainScale = options.brainScale ?? 120;
  const cosmosRadius = options.cosmosRadius ?? 180;
  const rng = mulberry32(options.seed ?? 42);

  const n = graph.nodes.length;
  const cosmos = new Float32Array(n * 3);
  const brain = new Float32Array(n * 3);
  const degrees = new Uint32Array(n);
  const idToIdx = new Map<string, number>();
  const groupIndex = new Map<string, number>();

  for (let i = 0; i < n; i++) {
    const node = graph.nodes[i]!;
    idToIdx.set(node.id, i);
    const g = node.group ?? node.type ?? 'default';
    if (!groupIndex.has(g)) groupIndex.set(g, groupIndex.size);
  }

  for (const e of graph.edges) {
    const a = idToIdx.get(e.source);
    const b = idToIdx.get(e.target);
    if (a !== undefined) degrees[a]! += 1;
    if (b !== undefined) degrees[b]! += 1;
  }

  const groupCount = Math.max(1, groupIndex.size);

  // 1. Seed initial 2D cosmos (clustered ring) & 3D brain (anatomical lobes)
  const bPts: [number, number, number][] = [];
  for (let i = 0; i < n; i++) {
    const node = graph.nodes[i]!;
    const g = node.group ?? node.type ?? 'default';
    const gi = groupIndex.get(g) ?? 0;

    if (node.cosmos) {
      cosmos[i * 3] = node.cosmos[0];
      cosmos[i * 3 + 1] = node.cosmos[1];
      cosmos[i * 3 + 2] = 0;
    } else {
      const groupAngle = (gi / groupCount) * Math.PI * 2;
      const localAngle = rng() * Math.PI * 2;
      const clusterDist = groupCount === 1 ? 0 : cosmosRadius * 0.48;
      const jitter = Math.sqrt(rng()) * cosmosRadius * (groupCount === 1 ? 0.72 : 0.36);
      cosmos[i * 3] = Math.cos(groupAngle) * clusterDist + Math.cos(localAngle) * jitter;
      cosmos[i * 3 + 1] = Math.sin(groupAngle) * clusterDist + Math.sin(localAngle) * jitter;
      cosmos[i * 3 + 2] = 0;
    }

    if (node.brain) {
      // Detect whether precomputed coords are natural units (~[-1.2, 1.2]) or already world scaled
      const maxAbs = Math.max(Math.abs(node.brain[0]), Math.abs(node.brain[1]), Math.abs(node.brain[2]));
      const factor = maxAbs <= 2.5 ? 1 : 1 / brainScale;
      bPts.push([node.brain[0] * factor, node.brain[1] * factor, node.brain[2] * factor]);
    } else {
      const lobe: Vec3 = LOBE_SEEDS[gi % LOBE_SEEDS.length]!;
      const p: [number, number, number] = [
        lobe[0] + (rng() - 0.5) * 0.34,
        lobe[1] + (rng() - 0.5) * 0.3,
        lobe[2] + (rng() - 0.5) * 0.38,
      ];
      containInBrain(p, 0.09);
      bPts.push(p);
    }
  }

  // 2. Gentle 3D brain relaxation (repulsion + edge attraction + SDF containment)
  // Capped at O(n^2) for n<=300, sampled repulsion for larger graphs to stay < 15ms.
  const iters = n <= 200 ? 22 : 10;
  const maxPairs = Math.min(n, 80);
  for (let iter = 0; iter < iters; iter++) {
    const step = 0.06 * (1 - iter / (iters + 4));
    for (let i = 0; i < n; i++) {
      if (graph.nodes[i]?.brain) continue;
      const pi = bPts[i]!;
      let fx = 0, fy = 0, fz = 0;

      // Pairwise repulsion (exact for small graphs, strided for large graphs)
      const stride = n > maxPairs ? Math.ceil(n / maxPairs) : 1;
      for (let j = (i + iter) % stride; j < n; j += stride) {
        if (i === j) continue;
        const pj = bPts[j]!;
        const dx = pi[0] - pj[0];
        const dy = pi[1] - pj[1];
        const dz = pi[2] - pj[2];
        const d2 = dx * dx + dy * dy + dz * dz + 0.008;
        if (d2 < 0.16) {
          const inv = 0.0045 / (d2 * Math.sqrt(d2));
          fx += dx * inv;
          fy += dy * inv;
          fz += dz * inv;
        }
      }

      // Clamp step magnitude
      const fLen = Math.hypot(fx, fy, fz);
      if (fLen > 0.25) {
        const s = 0.25 / fLen;
        fx *= s; fy *= s; fz *= s;
      }
      pi[0] += fx * step;
      pi[1] += fy * step;
      pi[2] += fz * step;
      containInBrain(pi, 0.09);
    }

    // Edge attraction pulls connected concepts gently closer inside the cortex
    for (const e of graph.edges) {
      const a = idToIdx.get(e.source);
      const b = idToIdx.get(e.target);
      if (a === undefined || b === undefined || a === b) continue;
      const pa = bPts[a]!;
      const pb = bPts[b]!;
      const dx = pb[0] - pa[0];
      const dy = pb[1] - pa[1];
      const dz = pb[2] - pa[2];
      const pull = 0.04 * step;
      if (!graph.nodes[a]?.brain) {
        pa[0] += dx * pull; pa[1] += dy * pull; pa[2] += dz * pull;
      }
      if (!graph.nodes[b]?.brain) {
        pb[0] -= dx * pull; pb[1] -= dy * pull; pb[2] -= dz * pull;
      }
    }
  }

  for (let i = 0; i < n; i++) {
    const p = bPts[i]!;
    containInBrain(p, 0.08);
    brain[i * 3] = p[0] * brainScale;
    brain[i * 3 + 1] = p[1] * brainScale;
    brain[i * 3 + 2] = p[2] * brainScale;
  }

  return { cosmos, brain, groupIndex, degrees };
}
