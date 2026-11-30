/**
 * Procedural anatomical cortical mesh generator — MIT-clean, zero external assets.
 *
 * Replaces thousands of heavy overlapping additive billboard sprites with a single
 * indexed triangle mesh projected smoothly onto `sdf(x,y,z) = 0` with organic
 * gyri/sulci cortical fold relief, smooth vertex normals, and per-vertex fold/region
 * attributes for iridescent Fresnel glass shading.
 *
 * Performance: ~1,280 triangles on mobile (detail=3), ~5,120 on desktop (detail=4)
 * rendered in a single GPU draw call with near-zero overdraw.
 */
import { corticalFold, gradient, sdf } from './sdf';

export interface CorticalMeshData {
  /** World-scaled vertex positions [x0,y0,z0, ...]. */
  positions: Float32Array;
  /** Unit outward vertex normals [nx0,ny0,nz0, ...]. */
  normals: Float32Array;
  /** Per-vertex normalized gyrus/sulcus relief in [0, 1] (0 = deep sulcus, 1 = ridge crest). */
  folds: Float32Array;
  /** Per-vertex anatomical region (0 = cerebrum, 1 = cerebellum, 2 = brainstem). */
  regions: Float32Array;
  /** Indexed triangle list. */
  indices: Uint32Array;
  vertexCount: number;
  triangleCount: number;
}

export interface CorticalMeshOptions {
  /** Icosahedron subdivision level: 3 (~642 verts, mobile), 4 (~2,562 verts, desktop). Default 4. */
  detail?: number;
  /** World-space scale multiplier applied to natural SDF units. Default 1. */
  scale?: number;
  /** Amplitude of cortical gyri/sulci relief in natural units. Default 0.024. */
  foldAmplitude?: number;
}

/** Build a subdivided unit icosphere (pure JS, no Three.js dependency so unit tests are fast). */
function buildUnitIcosphere(detail: number): { verts: number[]; tris: number[] } {
  const t = (1 + Math.sqrt(5)) / 2;
  const rawVerts: [number, number, number][] = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ];

  const verts: number[] = [];
  for (const [x, y, z] of rawVerts) {
    const l = Math.hypot(x, y, z);
    verts.push(x / l, y / l, z / l);
  }

  let tris: number[] = [
    0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11,
    1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
    3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9,
    4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
  ];

  const clampedDetail = Math.max(1, Math.min(5, Math.floor(detail)));
  for (let d = 0; d < clampedDetail; d++) {
    const midCache = new Map<string, number>();
    const getMid = (a: number, b: number): number => {
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      const key = `${lo}_${hi}`;
      const existing = midCache.get(key);
      if (existing !== undefined) return existing;
      const mx = (verts[lo * 3]! + verts[hi * 3]!) * 0.5;
      const my = (verts[lo * 3 + 1]! + verts[hi * 3 + 1]!) * 0.5;
      const mz = (verts[lo * 3 + 2]! + verts[hi * 3 + 2]!) * 0.5;
      const len = Math.hypot(mx, my, mz) || 1;
      const idx = verts.length / 3;
      verts.push(mx / len, my / len, mz / len);
      midCache.set(key, idx);
      return idx;
    };

    const nextTris: number[] = [];
    for (let i = 0; i < tris.length; i += 3) {
      const a = tris[i]!;
      const b = tris[i + 1]!;
      const c = tris[i + 2]!;
      const ab = getMid(a, b);
      const bc = getMid(b, c);
      const ca = getMid(c, a);
      nextTris.push(
        a, ab, ca,
        b, bc, ab,
        c, ca, bc,
        ab, bc, ca,
      );
    }
    tris = nextTris;
  }

  return { verts, tris };
}

/**
 * Ray-march + Newton-project a unit direction from the brain's interior center
 * onto the exact SDF=0 isosurface, producing a watertight anatomical surface.
 */
function projectRayToBrainSurface(dx: number, dy: number, dz: number): [number, number, number] {
  // Start inside the cerebrum center (guaranteed sdf < 0)
  const ox = 0;
  const oy = 0.04;
  const oz = -0.02;

  // Bracket the root along the ray [lo, hi]
  let lo = 0.0;
  let hi = 1.45;
  // Refine outward bound if needed
  while (sdf(ox + dx * hi, oy + dy * hi, oz + dz * hi) < 0 && hi < 2.2) {
    hi += 0.25;
  }

  // Binary search along the ray for rock-solid convergence (handles concavities like fissure/stem)
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) * 0.5;
    const s = sdf(ox + dx * mid, oy + dy * mid, oz + dz * mid);
    if (s < 0) lo = mid;
    else hi = mid;
  }

  let px = ox + dx * ((lo + hi) * 0.5);
  let py = oy + dy * ((lo + hi) * 0.5);
  let pz = oz + dz * ((lo + hi) * 0.5);

  // 4 gentle Newton polish steps perpendicular to the surface
  for (let k = 0; k < 4; k++) {
    const s = sdf(px, py, pz);
    if (Math.abs(s) < 1e-4) break;
    const g = gradient([px, py, pz]);
    px -= g[0] * s * 0.7;
    py -= g[1] * s * 0.7;
    pz -= g[2] * s * 0.7;
  }

  return [px, py, pz];
}

/** Generate a deterministic, smooth-normal cortical brain triangle mesh. */
export function buildCorticalMesh(options: CorticalMeshOptions = {}): CorticalMeshData {
  const detail = options.detail ?? 4;
  const scale = options.scale ?? 1;
  const foldAmp = options.foldAmplitude ?? 0.024;

  const { verts, tris } = buildUnitIcosphere(detail);
  const vertexCount = verts.length / 3;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const folds = new Float32Array(vertexCount);
  const regions = new Float32Array(vertexCount);

  // Project each vertex onto the SDF isosurface + apply organic gyri/sulci relief
  for (let i = 0; i < vertexCount; i++) {
    const dx = verts[i * 3]!;
    const dy = verts[i * 3 + 1]!;
    const dz = verts[i * 3 + 2]!;
    const [sx, sy, sz] = projectRayToBrainSurface(dx, dy, dz);
    const nrm = gradient([sx, sy, sz]);
    const { fold, region } = corticalFold(sx, sy, sz);

    const disp = fold * foldAmp;
    positions[i * 3] = (sx + nrm[0] * disp) * scale;
    positions[i * 3 + 1] = (sy + nrm[1] * disp) * scale;
    positions[i * 3 + 2] = (sz + nrm[2] * disp) * scale;
    folds[i] = 0.5 + 0.5 * Math.max(-1, Math.min(1, fold));
    regions[i] = region;
  }

  // Recompute smooth area-weighted vertex normals from displaced triangles so
  // cortical gyri and sulci catch Fresnel & specular rim light crisply.
  const indices = new Uint32Array(tris);
  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i]! * 3;
    const ib = indices[i + 1]! * 3;
    const ic = indices[i + 2]! * 3;

    const ax = positions[ia]!, ay = positions[ia + 1]!, az = positions[ia + 2]!;
    const bx = positions[ib]!, by = positions[ib + 1]!, bz = positions[ib + 2]!;
    const cx = positions[ic]!, cy = positions[ic + 1]!, cz = positions[ic + 2]!;

    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;

    normals[ia]! += nx; normals[ia + 1]! += ny; normals[ia + 2]! += nz;
    normals[ib]! += nx; normals[ib + 1]! += ny; normals[ib + 2]! += nz;
    normals[ic]! += nx; normals[ic + 1]! += ny; normals[ic + 2]! += nz;
  }

  for (let i = 0; i < vertexCount; i++) {
    const k = i * 3;
    const len = Math.hypot(normals[k]!, normals[k + 1]!, normals[k + 2]!) || 1;
    normals[k] = normals[k]! / len;
    normals[k + 1] = normals[k + 1]! / len;
    normals[k + 2] = normals[k + 2]! / len;
  }

  return {
    positions,
    normals,
    folds,
    regions,
    indices,
    vertexCount,
    triangleCount: indices.length / 3,
  };
}
