/**
 * <BrainViewCanvas /> — Standalone, mobile-first, 60-120 fps 3D holographic brain
 * & 2D cosmos visualizer powered by @brainpick/brain-view.
 *
 * Features:
 *  - Procedural Fresnel glass cortical shell with gyri/sulci folds (1 draw call)
 *  - Curved Bezier neural pathways with traveling synaptic light packets
 *  - Smooth spring-damped one-finger touch orbit, pinch dolly, double-tap flight
 *  - Live audio-reactive pulsing (Parakeet voice input ready)
 *  - Imperative BrainViewController API (spotlight, firePath, pulseNodes, flyTo, setMode)
 */
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import CameraControlsImpl from 'camera-controls';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import * as THREE from 'three';
import { buildCorticalMesh } from './corticalMesh';
import { computeBrainLayout } from './layout';
import { sampleCurvedEdge } from './neuralEdges';
import { mulberry32 } from './sdf';
import {
  AMBIENT_DUST_FRAGMENT,
  AMBIENT_DUST_VERTEX,
  CORTICAL_SHELL_FRAGMENT,
  CORTICAL_SHELL_VERTEX,
  NEURAL_EDGE_FRAGMENT,
  NEURAL_EDGE_VERTEX,
  NEURAL_NODE_FRAGMENT,
  NEURAL_NODE_VERTEX,
} from './shaders';
import { resolveTheme } from './themes';
import type {
  BrainGraphData,
  BrainNode,
  BrainViewController,
  BrainViewMode,
  BrainViewProps,
  BrainViewTheme,
  SpotlightOptions,
} from './types';

CameraControlsImpl.install({ THREE });

const BRAIN_SCALE = 120;
const EDGE_SEGMENTS = 6;
const MAX_VISIBLE_LABELS = 14;

interface SceneState {
  mode: BrainViewMode;
  morph: number;
  time: number;
  audioEnergy: number;
  selectedId: string | null;
  hoveredId: string | null;
  spotlightIds: Set<string>;
  nodeActivity: Float32Array;
  edgeFire: Float32Array;
  dirtyHighlights: boolean;
  flyTarget: THREE.Vector3 | null;
  resetRequested: boolean;
  lastTouchTime: number;
}

function detectMobileQuality(quality: 'auto' | 'high' | 'mobile'): boolean {
  if (quality === 'mobile') return true;
  if (quality === 'high') return false;
  if (typeof window === 'undefined') return false;
  return window.innerWidth < 820 || (navigator.maxTouchPoints ?? 0) > 0;
}

interface LabelEntry {
  id: string;
  title: string;
  x: number;
  y: number;
  priority: number;
  active: boolean;
}

interface InternalSceneProps {
  graph: BrainGraphData;
  theme: BrainViewTheme;
  isMobile: boolean;
  autoRotate: boolean;
  showLabels: boolean;
  sceneState: React.MutableRefObject<SceneState>;
  onNodeSelect?: (node: BrainNode | null) => void;
  onNodeHover?: (node: BrainNode | null) => void;
  onNodeFocus?: (node: BrainNode) => void;
  onLabelsUpdate: (labels: LabelEntry[]) => void;
}

function BrainScene({
  graph,
  theme,
  isMobile,
  autoRotate,
  showLabels,
  sceneState,
  onNodeSelect,
  onNodeHover,
  onNodeFocus,
  onLabelsUpdate,
}: InternalSceneProps) {
  const { camera, gl, size } = useThree();
  const controlsRef = useRef<CameraControlsImpl | null>(null);

  const layout = useMemo(
    () => computeBrainLayout(graph, { brainScale: BRAIN_SCALE, cosmosRadius: 185, seed: 42 }),
    [graph],
  );

  const idToIndex = useMemo(() => {
    const map = new Map<string, number>();
    graph.nodes.forEach((n, idx) => map.set(n.id, idx));
    return map;
  }, [graph.nodes]);

  const adjacency = useMemo(() => {
    const adj = new Map<number, Set<number>>();
    for (const e of graph.edges) {
      const a = idToIndex.get(e.source);
      const b = idToIndex.get(e.target);
      if (a === undefined || b === undefined) continue;
      if (!adj.has(a)) adj.set(a, new Set());
      if (!adj.has(b)) adj.set(b, new Set());
      adj.get(a)!.add(b);
      adj.get(b)!.add(a);
    }
    return adj;
  }, [graph.edges, idToIndex]);

  // Keep activity & fire buffers sized to graph
  useEffect(() => {
    const st = sceneState.current;
    st.nodeActivity = new Float32Array(graph.nodes.length).fill(-10);
    st.edgeFire = new Float32Array(graph.edges.length).fill(-10);
    st.dirtyHighlights = true;
  }, [graph.nodes.length, graph.edges.length, sceneState]);

  // 1. Procedural Cortical Shell (1 single draw call!)
  const shellGeo = useMemo(() => {
    const data = buildCorticalMesh({
      detail: isMobile ? 3 : 4,
      scale: BRAIN_SCALE * 1.04,
      foldAmplitude: 0.025,
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
    geo.setAttribute('aFold', new THREE.BufferAttribute(data.folds, 1));
    geo.setAttribute('aRegion', new THREE.BufferAttribute(data.regions, 1));
    geo.setIndex(new THREE.BufferAttribute(data.indices, 1));
    geo.computeBoundingSphere();
    return geo;
  }, [isMobile]);

  const shellMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: CORTICAL_SHELL_VERTEX,
        fragmentShader: CORTICAL_SHELL_FRAGMENT,
        uniforms: {
          uMorph: { value: 1 },
          uTime: { value: 0 },
          uAudioEnergy: { value: 0 },
          uPrimary: { value: new THREE.Vector3(...theme.shellPrimary) },
          uSecondary: { value: new THREE.Vector3(...theme.shellSecondary) },
          uAccent: { value: new THREE.Vector3(...theme.shellAccent) },
          uOpacity: { value: 0.92 },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      }),
    [theme],
  );

  // 2. Instanced Neural Nodes
  const { nodeGeo, nodeHighlightAttr, nodeActivityAttr, nodeColors } = useMemo(() => {
    const n = graph.nodes.length;
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    geo.instanceCount = n;

    const colors = new Float32Array(n * 3);
    const radii = new Float32Array(n);
    const highlights = new Float32Array(n);
    const activities = new Float32Array(n).fill(-10);
    const staggers = new Float32Array(n);
    const tmpCol = new THREE.Color();

    for (let i = 0; i < n; i++) {
      const node = graph.nodes[i]!;
      const group = node.group ?? node.type ?? 'default';
      const gi = layout.groupIndex.get(group) ?? 0;
      const hex = node.color ?? theme.palette[gi % theme.palette.length] ?? '#38bdf8';
      tmpCol.set(hex);
      colors[i * 3] = tmpCol.r;
      colors[i * 3 + 1] = tmpCol.g;
      colors[i * 3 + 2] = tmpCol.b;

      const deg = layout.degrees[i] ?? 0;
      const w = node.weight ?? 1;
      radii[i] = Math.min(18, 5.2 + Math.sqrt(deg + w) * 2.1);
      staggers[i] = ((i * 2654435761) >>> 0) / 4294967296;
    }

    const hiAttr = new THREE.InstancedBufferAttribute(highlights, 1);
    const actAttr = new THREE.InstancedBufferAttribute(activities, 1);
    geo.setAttribute('iCosmos', new THREE.InstancedBufferAttribute(layout.cosmos, 3));
    geo.setAttribute('iBrain', new THREE.InstancedBufferAttribute(layout.brain, 3));
    geo.setAttribute('iColor', new THREE.InstancedBufferAttribute(colors, 3));
    geo.setAttribute('iRadius', new THREE.InstancedBufferAttribute(radii, 1));
    geo.setAttribute('iHighlight', hiAttr);
    geo.setAttribute('iActivity', actAttr);
    geo.setAttribute('iStagger', new THREE.InstancedBufferAttribute(staggers, 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 420);

    return { nodeGeo: geo, nodeHighlightAttr: hiAttr, nodeActivityAttr: actAttr, nodeColors: colors };
  }, [graph.nodes, layout, theme.palette]);

  const nodeMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: NEURAL_NODE_VERTEX,
        fragmentShader: NEURAL_NODE_FRAGMENT,
        uniforms: {
          uMorph: { value: 1 },
          uTime: { value: 0 },
          uDim: { value: 0 },
          uAudioEnergy: { value: 0 },
        },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    [],
  );

  // 3. Curved Neural Edges
  const { edgeGeo, edgeHighlightAttr, edgeFireAttr, edgeEndpoints } = useMemo(() => {
    const segs = isMobile ? 4 : EDGE_SEGMENTS;
    const validEdges: { a: number; b: number; idx: number }[] = [];
    for (let eIdx = 0; eIdx < graph.edges.length; eIdx++) {
      const e = graph.edges[eIdx]!;
      const a = idToIndex.get(e.source);
      const b = idToIndex.get(e.target);
      if (a !== undefined && b !== undefined && a !== b) {
        validEdges.push({ a, b, idx: eIdx });
      }
    }

    const vertCount = validEdges.length * segs * 2;
    const pos = new Float32Array(vertCount * 3);
    const brainPos = new Float32Array(vertCount * 3);
    const col = new Float32Array(vertCount * 3);
    const tAttr = new Float32Array(vertCount);
    const stagger = new Float32Array(vertCount);
    const hi = new Float32Array(vertCount);
    const fire = new Float32Array(vertCount).fill(-10);

    let ptr = 0;
    for (let i = 0; i < validEdges.length; i++) {
      const { a, b } = validEdges[i]!;
      const cA: [number, number, number] = [layout.cosmos[a * 3]!, layout.cosmos[a * 3 + 1]!, layout.cosmos[a * 3 + 2]!];
      const cB: [number, number, number] = [layout.cosmos[b * 3]!, layout.cosmos[b * 3 + 1]!, layout.cosmos[b * 3 + 2]!];
      const bA: [number, number, number] = [layout.brain[a * 3]!, layout.brain[a * 3 + 1]!, layout.brain[a * 3 + 2]!];
      const bB: [number, number, number] = [layout.brain[b * 3]!, layout.brain[b * 3 + 1]!, layout.brain[b * 3 + 2]!];
      const pts = sampleCurvedEdge(cA, cB, bA, bB, segs, 0.2);

      const rA = nodeColors[a * 3]!, gA = nodeColors[a * 3 + 1]!, blA = nodeColors[a * 3 + 2]!;
      const rB = nodeColors[b * 3]!, gB = nodeColors[b * 3 + 1]!, blB = nodeColors[b * 3 + 2]!;
      const stA = ((a * 2654435761) >>> 0) / 4294967296;
      const stB = ((b * 2654435761) >>> 0) / 4294967296;

      for (let s = 0; s < segs; s++) {
        const p0 = pts[s]!;
        const p1 = pts[s + 1]!;
        for (const pt of [p0, p1]) {
          pos[ptr * 3] = pt.cosmos[0];
          pos[ptr * 3 + 1] = pt.cosmos[1];
          pos[ptr * 3 + 2] = pt.cosmos[2];
          brainPos[ptr * 3] = pt.brain[0];
          brainPos[ptr * 3 + 1] = pt.brain[1];
          brainPos[ptr * 3 + 2] = pt.brain[2];
          col[ptr * 3] = rA + (rB - rA) * pt.t;
          col[ptr * 3 + 1] = gA + (gB - gA) * pt.t;
          col[ptr * 3 + 2] = blA + (blB - blA) * pt.t;
          tAttr[ptr] = pt.t;
          stagger[ptr] = stA + (stB - stA) * pt.t;
          ptr++;
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    const hiBuf = new THREE.BufferAttribute(hi, 1);
    const fireBuf = new THREE.BufferAttribute(fire, 1);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aBrain', new THREE.BufferAttribute(brainPos, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('aT', new THREE.BufferAttribute(tAttr, 1));
    geo.setAttribute('aStagger', new THREE.BufferAttribute(stagger, 1));
    geo.setAttribute('aHighlight', hiBuf);
    geo.setAttribute('aFire', fireBuf);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 420);

    return {
      edgeGeo: geo,
      edgeHighlightAttr: hiBuf,
      edgeFireAttr: fireBuf,
      edgeEndpoints: { list: validEdges, vertsPerEdge: segs * 2 },
    };
  }, [graph.edges, idToIndex, isMobile, layout, nodeColors]);

  const edgeMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: NEURAL_EDGE_VERTEX,
        fragmentShader: NEURAL_EDGE_FRAGMENT,
        uniforms: {
          uMorph: { value: 1 },
          uTime: { value: 0 },
          uDim: { value: 0 },
          uOpacity: { value: 0.2 },
          uPulseColor: { value: new THREE.Vector3(...theme.pulseColor) },
        },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    [theme.pulseColor],
  );

  // 4. Ambient Synaptic Dust (1 draw call)
  const dustGeo = useMemo(() => {
    const count = isMobile ? 90 : 180;
    const rng = mulberry32(1337);
    const positions = new Float32Array(count * 3);
    const phases = new Float32Array(count);
    const sizes = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const r = 165 + rng() * 240;
      const theta = rng() * Math.PI * 2;
      const phi = Math.acos(2 * rng() - 1);
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.cos(phi);
      positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
      phases[i] = rng() * Math.PI * 2;
      sizes[i] = 1.1 + rng() * 2.2;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    return geo;
  }, [isMobile]);

  const dustMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: AMBIENT_DUST_VERTEX,
        fragmentShader: AMBIENT_DUST_FRAGMENT,
        uniforms: {
          uTime: { value: 0 },
          uAudioEnergy: { value: 0 },
          uPixelRatio: { value: typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1 },
          uColor: { value: new THREE.Vector3(...theme.shellPrimary) },
        },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    [theme.shellPrimary],
  );

  // Dispose GPU buffers cleanly on unmount / rebuild
  useEffect(() => {
    return () => {
      shellGeo.dispose();
      shellMat.dispose();
      nodeGeo.dispose();
      nodeMat.dispose();
      edgeGeo.dispose();
      edgeMat.dispose();
      dustGeo.dispose();
      dustMat.dispose();
    };
  }, [shellGeo, shellMat, nodeGeo, nodeMat, edgeGeo, edgeMat, dustGeo, dustMat]);

  // 5. Spring-damped mobile-first camera controls
  useEffect(() => {
    const controls = new CameraControlsImpl(camera as THREE.PerspectiveCamera, gl.domElement);
    const A = CameraControlsImpl.ACTION;
    controls.mouseButtons.left = A.ROTATE;
    controls.mouseButtons.right = A.TRUCK;
    controls.mouseButtons.middle = A.DOLLY;
    controls.mouseButtons.wheel = A.DOLLY;
    controls.touches.one = A.TOUCH_ROTATE;
    controls.touches.two = A.TOUCH_DOLLY_ROTATE;
    controls.touches.three = A.TOUCH_TRUCK;
    // Euphoric spring-damped feel
    controls.smoothTime = isMobile ? 0.22 : 0.26;
    controls.draggingSmoothTime = isMobile ? 0.1 : 0.12;
    controls.minDistance = 120;
    controls.maxDistance = 660;
    controls.dollySpeed = 0.85;
    controls.azimuthRotateSpeed = isMobile ? 0.72 : 0.85;
    controls.polarRotateSpeed = isMobile ? 0.72 : 0.85;

    const startDist = isMobile ? 420 : 345;
    void controls.setLookAt(startDist * 0.62, startDist * 0.26, startDist * 0.74, 0, 0, 0, false);
    controlsRef.current = controls;

    const markTouch = () => {
      sceneState.current.lastTouchTime = performance.now();
    };
    controls.addEventListener('controlstart', markTouch);
    controls.addEventListener('control', markTouch);

    return () => {
      controls.removeEventListener('controlstart', markTouch);
      controls.removeEventListener('control', markTouch);
      controls.dispose();
      controlsRef.current = null;
    };
  }, [camera, gl.domElement, isMobile, sceneState]);

  // 6. Crisp 3D screen-space node picker with drag threshold & double-tap flight
  const scratchVec = useMemo(() => new THREE.Vector3(), []);

  const pickNodeAt = useCallback(
    (clientX: number, clientY: number): number | null => {
      const rect = gl.domElement.getBoundingClientRect();
      const px = clientX - rect.left;
      const py = clientY - rect.top;
      const m = sceneState.current.morph;
      const hitRadius = isMobile ? 28 : 18;
      let bestIdx: number | null = null;
      let bestScore = Infinity;

      for (let i = 0; i < graph.nodes.length; i++) {
        const cx = layout.cosmos[i * 3]!;
        const cy = layout.cosmos[i * 3 + 1]!;
        const cz = layout.cosmos[i * 3 + 2]!;
        const bx = layout.brain[i * 3]!;
        const by = layout.brain[i * 3 + 1]!;
        const bz = layout.brain[i * 3 + 2]!;
        scratchVec.set(cx + (bx - cx) * m, cy + (by - cy) * m, cz + (bz - cz) * m);
        scratchVec.project(camera);
        if (scratchVec.z >= 1 || scratchVec.z < -1) continue;
        const sx = (scratchVec.x * 0.5 + 0.5) * rect.width;
        const sy = (-scratchVec.y * 0.5 + 0.5) * rect.height;
        const dist = Math.hypot(sx - px, sy - py);
        if (dist <= hitRadius) {
          // Prefer closer-to-camera nodes when overlapping
          const score = dist + scratchVec.z * 8;
          if (score < bestScore) {
            bestScore = score;
            bestIdx = i;
          }
        }
      }
      return bestIdx;
    },
    [camera, gl.domElement, graph.nodes.length, isMobile, layout, sceneState, scratchVec],
  );

  useEffect(() => {
    const dom = gl.domElement;
    let downX = 0;
    let downY = 0;
    let lastTapTime = 0;
    let lastTapId: string | null = null;

    const onPointerDown = (e: PointerEvent) => {
      downX = e.clientX;
      downY = e.clientY;
    };

    const onPointerMove = (e: PointerEvent) => {
      if (isMobile) return;
      const idx = pickNodeAt(e.clientX, e.clientY);
      const nextId = idx !== null ? graph.nodes[idx]!.id : null;
      if (nextId !== sceneState.current.hoveredId) {
        sceneState.current.hoveredId = nextId;
        sceneState.current.dirtyHighlights = true;
        dom.style.cursor = nextId ? 'pointer' : 'grab';
        onNodeHover?.(idx !== null ? graph.nodes[idx]! : null);
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
      // Generous drag tolerance so orbiting never triggers accidental node clicks
      if (moved > 8) return;
      const idx = pickNodeAt(e.clientX, e.clientY);
      if (idx === null) {
        sceneState.current.selectedId = null;
        sceneState.current.dirtyHighlights = true;
        onNodeSelect?.(null);
        return;
      }

      const node = graph.nodes[idx]!;
      sceneState.current.selectedId = node.id;
      sceneState.current.dirtyHighlights = true;
      onNodeSelect?.(node);

      const now = performance.now();
      if (lastTapId === node.id && now - lastTapTime < 340) {
        // Double-tap / double-click: smooth focus flight
        const m = sceneState.current.morph;
        const tx = layout.cosmos[idx * 3]! + (layout.brain[idx * 3]! - layout.cosmos[idx * 3]!) * m;
        const ty = layout.cosmos[idx * 3 + 1]! + (layout.brain[idx * 3 + 1]! - layout.cosmos[idx * 3 + 1]!) * m;
        const tz = layout.cosmos[idx * 3 + 2]! + (layout.brain[idx * 3 + 2]! - layout.cosmos[idx * 3 + 2]!) * m;
        sceneState.current.flyTarget = new THREE.Vector3(tx, ty, tz);
        onNodeFocus?.(node);
        lastTapId = null;
      } else {
        lastTapId = node.id;
        lastTapTime = now;
      }
    };

    dom.addEventListener('pointerdown', onPointerDown);
    dom.addEventListener('pointermove', onPointerMove);
    dom.addEventListener('pointerup', onPointerUp);
    return () => {
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('pointermove', onPointerMove);
      dom.removeEventListener('pointerup', onPointerUp);
    };
  }, [gl.domElement, graph.nodes, isMobile, layout, onNodeFocus, onNodeHover, onNodeSelect, pickNodeAt, sceneState]);

  // 7. Per-frame animation loop (zero JS allocations!)
  const labelTimer = useRef(0);
  const dimCurrent = useRef(0);

  useFrame((_, rawDelta) => {
    const delta = Math.min(rawDelta, 0.05);
    const st = sceneState.current;
    st.time += delta;

    // Morph smoothly between 2D cosmos (0) and 3D brain (1)
    const targetMorph = st.mode === 'brain' ? 1 : 0;
    st.morph += (targetMorph - st.morph) * Math.min(1, delta * 3.6);
    if (Math.abs(targetMorph - st.morph) < 0.001) st.morph = targetMorph;

    // Update dimming smoothly when spotlight or selection is active
    const hasFocus = st.spotlightIds.size > 0 || st.selectedId !== null || st.hoveredId !== null;
    const targetDim = hasFocus ? 1 : 0;
    dimCurrent.current += (targetDim - dimCurrent.current) * Math.min(1, delta * 5.5);

    // Push uniforms
    shellMat.uniforms.uMorph!.value = st.morph;
    shellMat.uniforms.uTime!.value = st.time;
    shellMat.uniforms.uAudioEnergy!.value = st.audioEnergy;

    nodeMat.uniforms.uMorph!.value = st.morph;
    nodeMat.uniforms.uTime!.value = st.time;
    nodeMat.uniforms.uDim!.value = dimCurrent.current;
    nodeMat.uniforms.uAudioEnergy!.value = st.audioEnergy;

    edgeMat.uniforms.uMorph!.value = st.morph;
    edgeMat.uniforms.uTime!.value = st.time;
    edgeMat.uniforms.uDim!.value = dimCurrent.current;

    dustMat.uniforms.uTime!.value = st.time;
    dustMat.uniforms.uAudioEnergy!.value = st.audioEnergy;

    // Sync highlight & activity GPU attributes only when dirty
    if (st.dirtyHighlights) {
      const hiArr = nodeHighlightAttr.array as Float32Array;
      const focusIdx = st.hoveredId ? idToIndex.get(st.hoveredId) : st.selectedId ? idToIndex.get(st.selectedId) : undefined;
      const focusNeighbors = focusIdx !== undefined ? adjacency.get(focusIdx) : undefined;

      for (let i = 0; i < graph.nodes.length; i++) {
        const id = graph.nodes[i]!.id;
        let level = 0;
        if (id === st.selectedId) level = 1.0;
        else if (id === st.hoveredId) level = 0.92;
        else if (st.spotlightIds.has(id)) level = 0.88;
        else if (focusNeighbors?.has(i)) level = 0.42;
        hiArr[i] = level;
      }
      nodeHighlightAttr.needsUpdate = true;

      const actArr = nodeActivityAttr.array as Float32Array;
      actArr.set(st.nodeActivity);
      nodeActivityAttr.needsUpdate = true;

      const edgeHi = edgeHighlightAttr.array as Float32Array;
      const edgeFire = edgeFireAttr.array as Float32Array;
      const { list, vertsPerEdge } = edgeEndpoints;
      for (let e = 0; e < list.length; e++) {
        const { a, b, idx } = list[e]!;
        const aId = graph.nodes[a]!.id;
        const bId = graph.nodes[b]!.id;
        const isLit =
          a === focusIdx ||
          b === focusIdx ||
          (st.spotlightIds.has(aId) && st.spotlightIds.has(bId));
        const val = isLit ? 1.0 : st.spotlightIds.has(aId) || st.spotlightIds.has(bId) ? 0.45 : 0.0;
        const fireTime = st.edgeFire[idx] ?? -10;
        const base = e * vertsPerEdge;
        for (let k = 0; k < vertsPerEdge; k++) {
          edgeHi[base + k] = val;
          edgeFire[base + k] = fireTime;
        }
      }
      edgeHighlightAttr.needsUpdate = true;
      edgeFireAttr.needsUpdate = true;
      st.dirtyHighlights = false;
    }

    // Camera controls & smooth flight
    const controls = controlsRef.current;
    if (controls) {
      if (st.resetRequested) {
        st.resetRequested = false;
        const dist = isMobile ? 420 : 345;
        if (st.mode === 'brain') {
          void controls.setLookAt(dist * 0.62, dist * 0.26, dist * 0.74, 0, 0, 0, true);
        } else {
          void controls.setLookAt(0, 0, isMobile ? 480 : 400, 0, 0, 0, true);
        }
      } else if (st.flyTarget) {
        const t = st.flyTarget;
        st.flyTarget = null;
        const dir = t.lengthSq() > 1 ? t.clone().normalize() : new THREE.Vector3(0.4, 0.25, 0.85).normalize();
        const camPos = t.clone().addScaledVector(dir, isMobile ? 210 : 175);
        void controls.setLookAt(camPos.x, camPos.y, camPos.z, t.x, t.y, t.z, true);
      } else if (autoRotate && st.mode === 'brain' && performance.now() - st.lastTouchTime > 4000) {
        controls.azimuthAngle += delta * 0.11;
      }
      controls.update(delta);
    }

    // Update throttled screen-space focus labels (~15 Hz, zero DOM thrash)
    if (showLabels) {
      labelTimer.current += delta;
      if (labelTimer.current >= 0.065) {
        labelTimer.current = 0;
        const candidates: LabelEntry[] = [];
        const m = st.morph;
        for (let i = 0; i < graph.nodes.length; i++) {
          const node = graph.nodes[i]!;
          const isSelected = node.id === st.selectedId;
          const isHovered = node.id === st.hoveredId;
          const isSpotlight = st.spotlightIds.has(node.id);
          const deg = layout.degrees[i] ?? 0;
          const priority =
            (isSelected ? 1000 : 0) +
            (isHovered ? 800 : 0) +
            (isSpotlight ? 600 : 0) +
            deg * 3 +
            (node.weight ?? 1);

          if (!isSelected && !isHovered && !isSpotlight && deg < 2 && graph.nodes.length > MAX_VISIBLE_LABELS) {
            continue;
          }

          const cx = layout.cosmos[i * 3]!;
          const cy = layout.cosmos[i * 3 + 1]!;
          const cz = layout.cosmos[i * 3 + 2]!;
          const bx = layout.brain[i * 3]!;
          const by = layout.brain[i * 3 + 1]!;
          const bz = layout.brain[i * 3 + 2]!;
          scratchVec.set(cx + (bx - cx) * m, cy + (by - cy) * m, cz + (bz - cz) * m);
          scratchVec.project(camera);
          if (scratchVec.z >= 1 || scratchVec.z < -1) continue;
          const sx = (scratchVec.x * 0.5 + 0.5) * size.width;
          const sy = (-scratchVec.y * 0.5 + 0.5) * size.height;
          if (sx < 16 || sx > size.width - 16 || sy < 16 || sy > size.height - 16) continue;

          candidates.push({
            id: node.id,
            title: node.title,
            x: sx,
            y: sy,
            priority: priority - scratchVec.z * 20,
            active: isSelected || isHovered || isSpotlight,
          });
        }
        candidates.sort((a, b) => b.priority - a.priority);
        const placed: LabelEntry[] = [];
        for (const c of candidates) {
          if (placed.length >= (isMobile ? 8 : MAX_VISIBLE_LABELS)) break;
          const overlaps = placed.some((p) => Math.abs(p.x - c.x) < 96 && Math.abs(p.y - c.y) < 26);
          if (!overlaps || c.active) placed.push(c);
        }
        onLabelsUpdate(placed);
      }
    }
  });

  return (
    <>
      <points geometry={dustGeo} material={dustMat} frustumCulled={false} />
      <mesh geometry={shellGeo} material={shellMat} frustumCulled={false} />
      <lineSegments geometry={edgeGeo} material={edgeMat} frustumCulled={false} />
      <mesh geometry={nodeGeo} material={nodeMat} frustumCulled={false} />
    </>
  );
}

export const BrainViewCanvas = forwardRef<BrainViewController, BrainViewProps>(function BrainViewCanvas(
  {
    graph,
    mode = 'brain',
    theme: themeProp,
    selectedNodeId = null,
    spotlightIds,
    audioEnergy = 0,
    quality = 'auto',
    autoRotate = true,
    showLabels = true,
    className,
    style,
    onNodeSelect,
    onNodeHover,
    onNodeFocus,
    onControllerReady,
  },
  ref,
) {
  const theme = useMemo(() => resolveTheme(themeProp), [themeProp]);
  const isMobile = useMemo(() => detectMobileQuality(quality), [quality]);
  const [labels, setLabels] = useState<LabelEntry[]>([]);
  const [caption, setCaption] = useState<string | null>(null);

  const layout = useMemo(
    () => computeBrainLayout(graph, { brainScale: BRAIN_SCALE, cosmosRadius: 185, seed: 42 }),
    [graph],
  );

  const sceneState = useRef<SceneState>({
    mode,
    morph: mode === 'brain' ? 1 : 0,
    time: 0,
    audioEnergy,
    selectedId: selectedNodeId,
    hoveredId: null,
    spotlightIds: new Set(spotlightIds ?? []),
    nodeActivity: new Float32Array(graph.nodes.length).fill(-10),
    edgeFire: new Float32Array(graph.edges.length).fill(-10),
    dirtyHighlights: true,
    flyTarget: null,
    resetRequested: false,
    lastTouchTime: -Infinity,
  });

  // Sync controlled props cleanly
  useEffect(() => {
    if (sceneState.current.mode !== mode) {
      sceneState.current.mode = mode;
      sceneState.current.resetRequested = true;
    }
  }, [mode]);

  useEffect(() => {
    sceneState.current.selectedId = selectedNodeId ?? null;
    sceneState.current.dirtyHighlights = true;
  }, [selectedNodeId]);

  useEffect(() => {
    if (spotlightIds !== undefined) {
      sceneState.current.spotlightIds = new Set(spotlightIds);
      sceneState.current.dirtyHighlights = true;
    }
  }, [spotlightIds]);

  useEffect(() => {
    sceneState.current.audioEnergy = Math.max(0, Math.min(1, audioEnergy));
  }, [audioEnergy]);

  const controller = useMemo<BrainViewController>(() => {
    const idToIdx = new Map<string, number>();
    graph.nodes.forEach((n, i) => idToIdx.set(n.id, i));

    const worldOf = (idx: number): THREE.Vector3 => {
      const m = sceneState.current.morph;
      const cx = layout.cosmos[idx * 3]!, cy = layout.cosmos[idx * 3 + 1]!, cz = layout.cosmos[idx * 3 + 2]!;
      const bx = layout.brain[idx * 3]!, by = layout.brain[idx * 3 + 1]!, bz = layout.brain[idx * 3 + 2]!;
      return new THREE.Vector3(cx + (bx - cx) * m, cy + (by - cy) * m, cz + (bz - cz) * m);
    };

    return {
      spotlight(nodeIds: string[], options?: SpotlightOptions) {
        const st = sceneState.current;
        const set = new Set(nodeIds);
        st.spotlightIds = set;
        setCaption(options?.caption ?? null);

        const now = st.time;
        const centroid = new THREE.Vector3();
        let count = 0;
        for (const id of nodeIds) {
          const idx = idToIdx.get(id);
          if (idx === undefined) continue;
          st.nodeActivity[idx] = now;
          centroid.add(worldOf(idx));
          count++;
        }

        if (options?.fireEdges !== false) {
          for (let e = 0; e < graph.edges.length; e++) {
            const edge = graph.edges[e]!;
            if (set.has(edge.source) || set.has(edge.target)) {
              st.edgeFire[e] = now;
            }
          }
        }

        if (options?.fly !== false && count > 0) {
          st.flyTarget = centroid.divideScalar(count);
        }
        st.dirtyHighlights = true;
      },

      clearSpotlight() {
        sceneState.current.spotlightIds.clear();
        sceneState.current.dirtyHighlights = true;
        setCaption(null);
      },

      firePath(nodeIds: string[]) {
        const st = sceneState.current;
        const set = new Set(nodeIds);
        const now = st.time;
        nodeIds.forEach((id, step) => {
          const idx = idToIdx.get(id);
          if (idx !== undefined) st.nodeActivity[idx] = now + step * 0.14;
        });
        for (let e = 0; e < graph.edges.length; e++) {
          const edge = graph.edges[e]!;
          if (set.has(edge.source) || set.has(edge.target)) {
            st.edgeFire[e] = now;
          }
        }
        st.dirtyHighlights = true;
      },

      pulseNodes(nodeIds: string[]) {
        const st = sceneState.current;
        const now = st.time;
        for (const id of nodeIds) {
          const idx = idToIdx.get(id);
          if (idx !== undefined) st.nodeActivity[idx] = now;
        }
        st.dirtyHighlights = true;
      },

      flyTo(nodeId: string) {
        const idx = idToIdx.get(nodeId);
        if (idx === undefined) return;
        sceneState.current.flyTarget = worldOf(idx);
      },

      resetCamera() {
        sceneState.current.resetRequested = true;
      },

      setMode(nextMode: BrainViewMode) {
        sceneState.current.mode = nextMode;
        sceneState.current.resetRequested = true;
      },

      setAudioEnergy(level: number) {
        sceneState.current.audioEnergy = Math.max(0, Math.min(1, level));
      },
    };
  }, [graph.edges, graph.nodes, layout]);

  useImperativeHandle(ref, () => controller, [controller]);

  useEffect(() => {
    onControllerReady?.(controller);
  }, [controller, onControllerReady]);

  return (
    <div
      className={className}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        touchAction: 'none',
        background: `radial-gradient(ellipse at 50% 42%, ${theme.backgroundTop} 0%, ${theme.backgroundBottom} 76%)`,
        ...style,
      }}
    >
      <Canvas
        camera={{ fov: 44, near: 1, far: 2500, position: [215, 90, 255] }}
        dpr={isMobile ? [1, 1.75] : [1, 2]}
        gl={{
          antialias: true,
          alpha: true,
          powerPreference: 'high-performance',
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1.15,
        }}
        style={{ position: 'absolute', inset: 0 }}
      >
        <BrainScene
          graph={graph}
          theme={theme}
          isMobile={isMobile}
          autoRotate={autoRotate}
          showLabels={showLabels}
          sceneState={sceneState}
          onNodeSelect={onNodeSelect}
          onNodeHover={onNodeHover}
          onNodeFocus={onNodeFocus}
          onLabelsUpdate={setLabels}
        />
      </Canvas>

      {showLabels && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            overflow: 'hidden',
          }}
        >
          {labels.map((lbl) => (
            <div
              key={lbl.id}
              style={{
                position: 'absolute',
                left: 0,
                top: 0,
                transform: `translate3d(${lbl.x}px, ${lbl.y - 16}px, 0) translate(-50%, -100%)`,
                padding: lbl.active ? '3px 9px' : '2px 7px',
                borderRadius: '999px',
                fontSize: lbl.active ? '12px' : '10.5px',
                fontWeight: lbl.active ? 600 : 500,
                letterSpacing: '0.01em',
                color: theme.labelColor,
                background: theme.labelBg,
                border: lbl.active
                  ? '1px solid rgba(103, 232, 249, 0.55)'
                  : '1px solid rgba(148, 163, 184, 0.2)',
                backdropFilter: 'blur(8px)',
                whiteSpace: 'nowrap',
                maxWidth: '180px',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                opacity: lbl.active ? 1 : 0.78,
                willChange: 'transform',
              }}
            >
              {lbl.title}
            </div>
          ))}
        </div>
      )}

      {caption && (
        <div
          style={{
            position: 'absolute',
            top: '68px',
            left: '50%',
            transform: 'translateX(-50%)',
            padding: '6px 14px',
            borderRadius: '999px',
            fontSize: '12px',
            fontWeight: 500,
            color: theme.labelColor,
            background: theme.labelBg,
            border: '1px solid rgba(56, 189, 248, 0.35)',
            backdropFilter: 'blur(12px)',
            pointerEvents: 'none',
            maxWidth: '88vw',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            textAlign: 'center',
          }}
        >
          {caption}
        </div>
      )}
    </div>
  );
});
