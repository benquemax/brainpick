/**
 * Next-generation translucent Fresnel cortical brain SHELL powered by
 * `@brainpick/brain-view` (`buildCorticalMesh` + iridescent gyri/sulci glass shader).
 *
 * Replaces thousands of heavy overlapping additive billboard sprites with a single
 * indexed anatomical cortical mesh draw call (detail=3 on mobile/weak GPUs, detail=4
 * on desktop) — dramatically lower GPU fillrate and sharper visual fidelity.
 */
import {
  BRAIN_VIEW_THEMES,
  buildCorticalMesh,
  CORTICAL_SHELL_FRAGMENT,
  CORTICAL_SHELL_VERTEX,
} from '@brainpick/brain-view';
import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useUI } from '../state/store';
import { bounds } from './brainSDF';
import type { GraphRuntime } from './runtime';
import { BRAIN } from './tuning';

export function BrainShell({ runtime }: { runtime: GraphRuntime }) {
  const meshRef = useRef<THREE.Mesh>(null);
  const gpuTier = useUI((s) => s.gpu.tier);
  const detail = gpuTier === 'high' ? 4 : 3;

  const geometry = useMemo(() => {
    const data = buildCorticalMesh({
      detail,
      scale: BRAIN.scale * 1.03,
      foldAmplitude: 0.025,
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
    geo.setAttribute('aFold', new THREE.BufferAttribute(data.folds, 1));
    geo.setAttribute('aRegion', new THREE.BufferAttribute(data.regions, 1));
    geo.setIndex(new THREE.BufferAttribute(data.indices, 1));
    const r = BRAIN.scale * Math.max(...bounds.max.map(Math.abs), ...bounds.min.map(Math.abs)) * 1.4;
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), r);
    return geo;
  }, [detail]);

  const material = useMemo(() => {
    const t = BRAIN_VIEW_THEMES.hologram;
    return new THREE.ShaderMaterial({
      vertexShader: CORTICAL_SHELL_VERTEX,
      fragmentShader: CORTICAL_SHELL_FRAGMENT,
      uniforms: {
        uMorph: { value: 0 },
        uTime: { value: 0 },
        uAudioEnergy: { value: 0 },
        uPrimary: { value: new THREE.Vector3(...t.shellPrimary) },
        uSecondary: { value: new THREE.Vector3(...t.shellSecondary) },
        uAccent: { value: new THREE.Vector3(...t.shellAccent) },
        uOpacity: { value: 0.88 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
  }, []);

  useEffect(() => {
    return () => {
      geometry.dispose();
      material.dispose();
    };
  }, [geometry, material]);

  useFrame(() => {
    material.uniforms.uMorph!.value = runtime.morph;
    material.uniforms.uTime!.value = runtime.now();
  });

  return <mesh ref={meshRef} geometry={geometry} material={material} frustumCulled={false} renderOrder={0} />;
}
