# `@brainpick/brain-view`

High-performance, mobile-first 3D holographic brain and 2D cosmos renderer for Brainpick knowledge graphs.

## Highlights

- **Single draw-call procedural cortical mesh** (`buildCorticalMesh`): MIT-clean, deterministic sulcus/gyrus cortical silhouette projected from `sdf(x, y, z)` with iridescent Fresnel glass shading — dramatically lower GPU fillrate overdraw than point-sprite clouds.
- **Curved neural pathways & synaptic pulses** (`sampleCurvedEdge`): organic 3D cortical arcs morphing smoothly to 2D cosmos lines, with bright traveling light packets (`firePath`, `spotlight`).
- **Euphoric mobile-first touch physics**: spring-damped one-finger orbit, pinch dolly, double-tap smooth flight, generous touch hitboxes, and live microphone `audioEnergy` pulsing.
- **Clean React + imperative controller API**: `<BrainViewCanvas />` + `BrainViewController` (`spotlight`, `firePath`, `pulseNodes`, `flyTo`, `resetCamera`, `setMode`, `setAudioEnergy`).

## Usage

```tsx
import { BrainViewCanvas, type BrainViewController } from '@brainpick/brain-view';
import { useRef } from 'react';

export function MyBrain({ graph }) {
  const ref = useRef<BrainViewController>(null);
  return (
    <BrainViewCanvas
      ref={ref}
      graph={graph}
      mode="brain"
      theme="hologram"
      onNodeSelect={(node) => console.log('Selected:', node?.title)}
    />
  );
}
```
