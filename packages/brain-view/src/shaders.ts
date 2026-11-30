/**
 * Next-generation GLSL shaders for @brainpick/brain-view (and shared with @brainpick/webui).
 *
 * Designed for:
 *  - Dramatic visual depth (Fresnel glass cortex, gyri/sulci ridge lighting, synaptic energy waves)
 *  - Low GPU fillrate & mobile 60-120 fps (1 mesh draw call instead of 12,000+ overlapping sprites)
 *  - Audio-reactive voice responsiveness (uAudioEnergy)
 */

export const CORTICAL_SHELL_VERTEX = /* glsl */ `
  attribute float aFold;
  attribute float aRegion;

  uniform float uTime;
  uniform float uAudioEnergy;

  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  varying float vFold;
  varying float vRegion;
  varying float vNdv;

  void main() {
    // Subtle living neural breath amplified gently by live microphone energy
    float breath = 1.0 + 0.004 * sin(uTime * 1.4 + position.y * 0.04) + uAudioEnergy * 0.032;
    vec3 displaced = position * breath;
    vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
    vec3 worldNormal = normalize(mat3(modelMatrix) * normal);
    vec3 viewDir = normalize(cameraPosition - worldPos.xyz);

    vNormalW = worldNormal;
    vWorldPos = worldPos.xyz;
    vFold = aFold;
    vRegion = aRegion;
    vNdv = dot(worldNormal, viewDir);

    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

export const CORTICAL_SHELL_FRAGMENT = /* glsl */ `
  precision highp float;

  uniform float uMorph;
  uniform float uTime;
  uniform float uAudioEnergy;
  uniform vec3 uPrimary;
  uniform vec3 uSecondary;
  uniform vec3 uAccent;
  uniform float uOpacity;

  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  varying float vFold;
  varying float vRegion;
  varying float vNdv;

  void main() {
    float appear = smoothstep(0.18, 0.94, uMorph);
    if (appear <= 0.001) discard;

    float absNdv = clamp(abs(vNdv), 0.0, 1.0);
    // Iridescent glass Fresnel rim: razor-crisp glowing silhouette, clear interior
    float fresnel = pow(1.0 - absNdv, 2.45);
    float innerRim = pow(1.0 - absNdv, 1.25);

    // Subtle cortical fold illumination: gyrus crests catch cool rim light, sulci stay deep
    float ridge = smoothstep(0.32, 0.92, vFold);
    float sulcusContour = smoothstep(0.46, 0.50, vFold) * (1.0 - smoothstep(0.50, 0.56, vFold));

    // Gentle holographic contour rings sweeping vertically up the cortex
    float wavePhase = fract(vWorldPos.y * 0.0055 - uTime * 0.16);
    float scanWave = exp(-pow((wavePhase - 0.5) * 9.0, 2.0));
    float fineGrid = 0.5 + 0.5 * sin(vWorldPos.y * 0.32 + uTime * 1.1);
    float microScan = mix(1.0, 0.86 + 0.14 * fineGrid, 0.45);

    // Front-facing vs far-side depth attenuation so the 3D form reads effortlessly
    float facing = mix(0.28, 1.0, smoothstep(-0.35, 0.35, vNdv));

    // Color shifts smoothly from primary cyan on silhouette to secondary violet in folds
    float hueMix = clamp(0.25 + 0.55 * (1.0 - ridge) + 0.2 * sin(vWorldPos.z * 0.014 + uTime * 0.35), 0.0, 1.0);
    vec3 baseCol = mix(uPrimary, uSecondary, hueMix);

    // Specular accent along grazing rim + gyrus creases + traveling neural wave
    vec3 col = baseCol * (0.06 + 0.44 * innerRim + 0.92 * fresnel);
    col += uAccent * (ridge * fresnel * 0.52 + sulcusContour * 0.14);
    col += uAccent * scanWave * (0.16 + 0.45 * fresnel + uAudioEnergy * 0.65);
    col *= (1.0 + uAudioEnergy * 0.55);

    // Soften brainstem slightly so cerebral lobes stay the visual hero
    float regionWeight = vRegion > 1.5 ? 0.65 : 1.0;
    float alpha = (0.045 + 0.54 * fresnel + 0.12 * ridge * innerRim + 0.14 * scanWave * fresnel)
      * facing * microScan * appear * uOpacity * regionWeight;

    gl_FragColor = vec4(col * facing * microScan * appear * uOpacity * regionWeight, clamp(alpha, 0.0, 0.92));
  }
`;

export const NEURAL_NODE_VERTEX = /* glsl */ `
  attribute vec3 iCosmos;
  attribute vec3 iBrain;
  attribute vec3 iColor;
  attribute float iRadius;
  attribute float iHighlight;
  attribute float iActivity;
  attribute float iStagger;

  uniform float uMorph;
  uniform float uTime;
  uniform float uDim;
  uniform float uAudioEnergy;

  varying vec2 vQuad;
  varying vec3 vColor;
  varying float vHighlight;
  varying float vPulse;
  varying float vDimmed;

  void main() {
    float span = 0.28;
    float m = clamp((uMorph - iStagger * span) / (1.0 - span), 0.0, 1.0);
    // Smooth easeInOutCubic morph
    float em = m < 0.5 ? 4.0 * m * m * m : 1.0 - pow(-2.0 * m + 2.0, 3.0) / 2.0;
    vec3 center = mix(iCosmos, iBrain, em);

    // Gentle living float in 3D brain mode
    float floatAmp = em * (0.55 + uAudioEnergy * 2.2);
    center.y += sin(uTime * 1.15 + iStagger * 25.0) * floatAmp;

    float pulse = 0.0;
    if (iActivity >= 0.0) {
      float age = (uTime - iActivity) / 2.1;
      if (age >= 0.0 && age < 1.0) {
        pulse = (1.0 - age) * (0.65 + 0.35 * sin(age * 16.0));
      }
    }

    float hi = clamp(iHighlight, 0.0, 1.0);
    float scale = iRadius * (1.0 + 0.38 * hi + 0.45 * pulse + uAudioEnergy * 0.12);

    vec4 mv = modelViewMatrix * vec4(center, 1.0);
    mv.xy += position.xy * scale;
    gl_Position = projectionMatrix * mv;

    vQuad = position.xy;
    vColor = iColor;
    vHighlight = hi;
    vPulse = pulse;
    vDimmed = uDim * (1.0 - hi);
  }
`;

export const NEURAL_NODE_FRAGMENT = /* glsl */ `
  precision highp float;

  varying vec2 vQuad;
  varying vec3 vColor;
  varying float vHighlight;
  varying float vPulse;
  varying float vDimmed;

  void main() {
    float r = length(vQuad);
    if (r > 1.0) discard;

    // Crisp incandescent white-tinted core + tight luminous chromatic halo
    float core = smoothstep(0.32, 0.06, r);
    float innerGlow = exp(-r * r * 7.5);
    float outerAura = pow(max(0.0, 1.0 - r), 3.2) * (0.34 + 0.55 * vHighlight + 0.65 * vPulse);

    // Crisp holographic focus ring on hovered / selected / spotlighted nodes
    float ringDist = abs(r - 0.68);
    float ring = smoothstep(0.09, 0.0, ringDist) * (vHighlight * 0.85 + vPulse * 0.7);

    float calm = mix(1.0, 0.14, vDimmed);
    vec3 hotCore = mix(vColor, vec3(1.0, 0.99, 1.0), 0.72) * core * (1.25 + 0.65 * vHighlight + 0.75 * vPulse);
    vec3 halo = vColor * (innerGlow * 0.85 + outerAura) * (1.0 + 0.85 * vHighlight + 0.95 * vPulse);
    vec3 ringCol = mix(vColor, vec3(0.85, 0.97, 1.0), 0.5) * ring;

    vec3 col = (hotCore + halo + ringCol) * calm;
    float alpha = clamp((core + innerGlow * 0.65 + outerAura + ring) * calm, 0.0, 1.0);
    gl_FragColor = vec4(col, alpha);
  }
`;

export const NEURAL_EDGE_VERTEX = /* glsl */ `
  attribute vec3 aBrain;
  attribute vec3 aColor;
  attribute float aT;
  attribute float aStagger;
  attribute float aHighlight;
  attribute float aFire;

  uniform float uMorph;

  varying vec3 vColor;
  varying float vT;
  varying float vHi;
  varying float vFire;

  void main() {
    float span = 0.28;
    float m = clamp((uMorph - aStagger * span) / (1.0 - span), 0.0, 1.0);
    float em = m < 0.5 ? 4.0 * m * m * m : 1.0 - pow(-2.0 * m + 2.0, 3.0) / 2.0;
    vec3 p = mix(position, aBrain, em);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);

    vColor = aColor;
    vT = aT;
    vHi = aHighlight;
    vFire = aFire;
  }
`;

export const NEURAL_EDGE_FRAGMENT = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform float uDim;
  uniform float uOpacity;
  uniform vec3 uPulseColor;

  varying vec3 vColor;
  varying float vT;
  varying float vHi;
  varying float vFire;

  void main() {
    float dimFactor = mix(1.0, 0.12, uDim * (1.0 - vHi));
    float base = uOpacity * dimFactor * (1.0 + 3.8 * vHi);
    vec3 col = vColor * base;
    float alpha = base;

    // Traveling synaptic light packet along fired edges
    if (vFire >= 0.0) {
      float age = (uTime - vFire) / 1.45;
      if (age >= 0.0 && age <= 1.0) {
        float dist = abs(vT - age);
        float packet = smoothstep(0.18, 0.0, dist) * (1.0 - age * 0.75);
        col += mix(vColor, uPulseColor, 0.65) * packet * 2.2;
        alpha += packet * 1.4;
      }
    }

    // Subtle idle ambient firing shimmer on highlighted edges
    if (vHi > 0.5) {
      float idleWave = smoothstep(0.16, 0.0, abs(vT - fract(uTime * 0.45)));
      col += uPulseColor * idleWave * 0.55;
      alpha += idleWave * 0.35;
    }

    gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
  }
`;

export const AMBIENT_DUST_VERTEX = /* glsl */ `
  attribute float aPhase;
  attribute float aSize;

  uniform float uTime;
  uniform float uAudioEnergy;
  uniform float uPixelRatio;

  varying float vAlpha;

  void main() {
    vec3 p = position;
    float t = uTime * 0.18 + aPhase;
    p.x += sin(t) * 6.0;
    p.y += cos(t * 0.85) * 5.0;
    p.z += sin(t * 0.65 + 1.4) * 6.0;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = clamp((aSize * uPixelRatio * 180.0) / max(40.0, -mv.z), 1.5, 6.0);
    vAlpha = (0.18 + 0.18 * sin(uTime * 1.3 + aPhase * 3.0)) * (1.0 + uAudioEnergy * 0.6);
  }
`;

export const AMBIENT_DUST_FRAGMENT = /* glsl */ `
  precision highp float;

  uniform vec3 uColor;
  varying float vAlpha;

  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c) * 2.0;
    if (d > 1.0) discard;
    float glow = pow(1.0 - d, 2.4);
    gl_FragColor = vec4(uColor * glow * vAlpha, glow * vAlpha);
  }
`;
