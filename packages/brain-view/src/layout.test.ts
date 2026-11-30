import { describe, expect, it } from 'vitest';
import { computeBrainLayout } from './layout';
import { computeNeuralArcControl, sampleCurvedEdge } from './neuralEdges';
import { sdf } from './sdf';

describe('neuralEdges', () => {
  it('samples smooth curved 3D arcs while preserving straight 2D cosmos lines', () => {
    const pts = sampleCurvedEdge([0, 0, 0], [100, 0, 0], [-40, 20, 30], [40, 20, 30], 6, 0.22);
    expect(pts).toHaveLength(7);
    expect(pts[0]!.t).toBe(0);
    expect(pts[6]!.t).toBe(1);
    // Midpoint in cosmos is straight (y = 0)
    expect(pts[3]!.cosmos[0]).toBeCloseTo(50, 5);
    expect(pts[3]!.cosmos[1]).toBeCloseTo(0, 5);
    // Midpoint in 3D brain arches gently outward from center
    const ctrl = computeNeuralArcControl([-40, 20, 30], [40, 20, 30], 0.22);
    expect(Math.hypot(ctrl[0], ctrl[1], ctrl[2])).toBeGreaterThan(Math.hypot(0, 20, 30));
    expect(Math.hypot(pts[3]!.brain[0], pts[3]!.brain[1], pts[3]!.brain[2])).toBeGreaterThan(
      Math.hypot(0, 20, 30),
    );
  });
});

describe('computeBrainLayout', () => {
  it('places all nodes deterministically inside the anatomical brain SDF', () => {
    const graph = {
      nodes: [
        { id: 'a', title: 'Uni', group: 'health' },
        { id: 'b', title: 'Kylmäaltistus', group: 'health' },
        { id: 'c', title: 'Yrittäjyys', group: 'business' },
        { id: 'd', title: 'Johtaminen', group: 'business' },
        { id: 'e', title: 'Mindset', group: 'mind' },
      ],
      edges: [
        { source: 'a', target: 'b' },
        { source: 'c', target: 'd' },
        { source: 'a', target: 'e' },
      ],
    };

    const scale = 120;
    const l1 = computeBrainLayout(graph, { brainScale: scale, seed: 42 });
    const l2 = computeBrainLayout(graph, { brainScale: scale, seed: 42 });
    expect(l1.brain).toEqual(l2.brain);
    expect(l1.degrees[0]).toBe(2);

    for (let i = 0; i < graph.nodes.length; i++) {
      const bx = l1.brain[i * 3]! / scale;
      const by = l1.brain[i * 3 + 1]! / scale;
      const bz = l1.brain[i * 3 + 2]! / scale;
      expect(sdf(bx, by, bz)).toBeLessThan(0);
    }
  });
});
