export { BrainViewCanvas } from './BrainViewCanvas';
export { buildCorticalMesh } from './corticalMesh';
export type { CorticalMeshData, CorticalMeshOptions } from './corticalMesh';
export { computeBrainLayout } from './layout';
export type { ComputedLayout, LayoutOptions } from './layout';
export { computeNeuralArcControl, sampleCurvedEdge } from './neuralEdges';
export type { CurvedEdgePoint } from './neuralEdges';
export { bounds, corticalFold, gradient, LOBE_SEEDS, mulberry32, sdf } from './sdf';
export {
  AMBIENT_DUST_FRAGMENT,
  AMBIENT_DUST_VERTEX,
  CORTICAL_SHELL_FRAGMENT,
  CORTICAL_SHELL_VERTEX,
  NEURAL_EDGE_FRAGMENT,
  NEURAL_EDGE_VERTEX,
  NEURAL_NODE_FRAGMENT,
  NEURAL_NODE_VERTEX,
} from './shaders';
export { BRAIN_VIEW_THEMES, resolveTheme } from './themes';
export type {
  BrainEdge,
  BrainGraphData,
  BrainNode,
  BrainViewController,
  BrainViewMode,
  BrainViewProps,
  BrainViewTheme,
  BrainViewThemePreset,
  SpotlightOptions,
  Vec3,
} from './types';
