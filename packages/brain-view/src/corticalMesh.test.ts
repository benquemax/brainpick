import { describe, expect, it } from 'vitest';
import { buildCorticalMesh } from './corticalMesh';
import { sdf } from './sdf';

describe('buildCorticalMesh', () => {
  it('generates a deterministic watertight cortical mesh with unit normals', () => {
    const a = buildCorticalMesh({ detail: 3, scale: 1 });
    const b = buildCorticalMesh({ detail: 3, scale: 1 });

    expect(a.vertexCount).toBe(642);
    expect(a.triangleCount).toBe(1280);
    expect(a.positions).toEqual(b.positions);
    expect(a.normals).toEqual(b.normals);

    // Every normal must be finite and unit length
    for (let i = 0; i < a.vertexCount; i++) {
      const nx = a.normals[i * 3]!;
      const ny = a.normals[i * 3 + 1]!;
      const nz = a.normals[i * 3 + 2]!;
      const len = Math.hypot(nx, ny, nz);
      expect(Number.isFinite(len)).toBe(true);
      expect(len).toBeCloseTo(1, 3);

      // Every vertex should lie close to the anatomical brain SDF surface (within fold relief)
      const px = a.positions[i * 3]!;
      const py = a.positions[i * 3 + 1]!;
      const pz = a.positions[i * 3 + 2]!;
      expect(Math.abs(sdf(px, py, pz))).toBeLessThan(0.12);
    }
  });

  it('produces higher resolution mesh at detail 4 while staying lightweight for GPU', () => {
    const mesh = buildCorticalMesh({ detail: 4, scale: 120 });
    expect(mesh.vertexCount).toBe(2562);
    expect(mesh.triangleCount).toBe(5120);
    expect(mesh.folds.length).toBe(mesh.vertexCount);
    expect(mesh.regions.length).toBe(mesh.vertexCount);

    // Verify fold variation exists across cerebral cortex
    let minFold = 1;
    let maxFold = 0;
    for (let i = 0; i < mesh.folds.length; i++) {
      const f = mesh.folds[i]!;
      if (f < minFold) minFold = f;
      if (f > maxFold) maxFold = f;
    }
    expect(maxFold - minFold).toBeGreaterThan(0.5);
  });
});
