export type Vec3 = readonly [number, number, number];

export type BrainViewMode = 'brain' | 'cosmos';

export interface BrainNode {
  id: string;
  title: string;
  group?: string;
  type?: string;
  description?: string;
  /** Optional precomputed 2D cosmos coordinates (in world units). */
  cosmos?: readonly [number, number];
  /** Optional precomputed 3D brain coordinates (in SDF natural units or world units). */
  brain?: Vec3;
  /** Node importance / degree (drives visual size & hub glow). */
  weight?: number;
  /** Optional explicit hex color override (e.g. '#38bdf8'). */
  color?: string;
  /** Arbitrary app-specific metadata (e.g. videoId, timestamp, quote count). */
  meta?: Record<string, unknown>;
}

export interface BrainEdge {
  source: string;
  target: string;
  kind?: 'link' | 'entity' | 'depends_on' | 'citation';
  weight?: number;
}

export interface BrainGraphData {
  nodes: BrainNode[];
  edges: BrainEdge[];
}

export interface BrainViewTheme {
  backgroundTop: string;
  backgroundBottom: string;
  shellPrimary: readonly [number, number, number];
  shellSecondary: readonly [number, number, number];
  shellAccent: readonly [number, number, number];
  pulseColor: readonly [number, number, number];
  palette: readonly string[];
  labelColor: string;
  labelBg: string;
}

export type BrainViewThemePreset = 'hologram' | 'obsidian-gold' | 'aurora';

export interface SpotlightOptions {
  /** Whether to fly the camera to the centroid of the spotlighted nodes. Default true. */
  fly?: boolean;
  /** Optional caption to display over the canvas. */
  caption?: string;
  /** Also fire synaptic light pulses along edges connecting these nodes. Default true. */
  fireEdges?: boolean;
}

export interface BrainViewController {
  /** Highlight a set of nodes, dim the rest, optionally fly camera and fire connecting edges. */
  spotlight: (nodeIds: string[], options?: SpotlightOptions) => void;
  /** Clear active spotlight and restore calm idle glow. */
  clearSpotlight: () => void;
  /** Trigger bright synaptic light pulses along a sequence of nodes & connecting edges. */
  firePath: (nodeIds: string[]) => void;
  /** Burst luminous activity ripples on specific nodes without changing selection/dimming. */
  pulseNodes: (nodeIds: string[]) => void;
  /** Smoothly fly the camera to focus a specific node. */
  flyTo: (nodeId: string) => void;
  /** Reset camera smoothly back to the heroic overview pose. */
  resetCamera: () => void;
  /** Morph smoothly between 3D holographic brain and 2D cosmos layout. */
  setMode: (mode: BrainViewMode) => void;
  /** Feed live microphone amplitude (0..1) for audio-reactive holographic breathing. */
  setAudioEnergy: (level: number) => void;
}

export interface BrainViewProps {
  graph: BrainGraphData;
  /** Initial or controlled visualization mode. Defaults to 'brain'. */
  mode?: BrainViewMode;
  /** Theme preset or custom theme override. Defaults to 'hologram'. */
  theme?: BrainViewThemePreset | Partial<BrainViewTheme>;
  /** Currently selected node id (controlled). */
  selectedNodeId?: string | null;
  /** Currently spotlighted node ids (controlled). */
  spotlightIds?: string[];
  /** Live audio energy (0..1) for voice-reactive brain pulsing. */
  audioEnergy?: number;
  /** Mobile / low-power quality profile ('auto' | 'high' | 'mobile'). Default 'auto'. */
  quality?: 'auto' | 'high' | 'mobile';
  /** Auto-rotate gently when idle in 3D brain mode. Default true. */
  autoRotate?: boolean;
  /** Show floating focus labels for hubs, hovered, selected, and spotlighted nodes. Default true. */
  showLabels?: boolean;
  /** Optional className for container. */
  className?: string;
  /** Optional inline styles for container. */
  style?: React.CSSProperties;
  /** Fired when user taps/clicks a node (null when clicking empty space). */
  onNodeSelect?: (node: BrainNode | null) => void;
  /** Fired on pointer hover changes. */
  onNodeHover?: (node: BrainNode | null) => void;
  /** Fired when double-tapping / double-clicking a node. */
  onNodeFocus?: (node: BrainNode) => void;
  /** Fired once the controller is ready. */
  onControllerReady?: (controller: BrainViewController) => void;
}
