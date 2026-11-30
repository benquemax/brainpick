import type { BrainViewTheme, BrainViewThemePreset } from './types';

export const BRAIN_VIEW_THEMES: Record<BrainViewThemePreset, BrainViewTheme> = {
  hologram: {
    backgroundTop: '#070b1a',
    backgroundBottom: '#02040a',
    shellPrimary: [0.22, 0.78, 1.0],
    shellSecondary: [0.48, 0.36, 1.0],
    shellAccent: [0.68, 0.94, 1.0],
    pulseColor: [0.45, 0.96, 1.0],
    palette: [
      '#38bdf8', // electric cyan
      '#818cf8', // periwinkle violet
      '#34d399', // bioluminescent mint
      '#f472b6', // neon rose
      '#fbbf24', // warm amber
      '#a78bfa', // soft amethyst
      '#2dd4bf', // teal glow
      '#fb7185', // coral pulse
    ],
    labelColor: '#e2ecff',
    labelBg: 'rgba(7, 12, 28, 0.78)',
  },
  'obsidian-gold': {
    backgroundTop: '#0d0c14',
    backgroundBottom: '#040407',
    shellPrimary: [0.96, 0.74, 0.32],
    shellSecondary: [0.28, 0.72, 0.96],
    shellAccent: [1.0, 0.91, 0.65],
    pulseColor: [1.0, 0.84, 0.42],
    palette: [
      '#f59e0b',
      '#38bdf8',
      '#fb7185',
      '#34d399',
      '#c084fc',
      '#facc15',
      '#60a5fa',
      '#f472b6',
    ],
    labelColor: '#fef3c7',
    labelBg: 'rgba(14, 12, 18, 0.82)',
  },
  aurora: {
    backgroundTop: '#05111a',
    backgroundBottom: '#02060b',
    shellPrimary: [0.16, 0.92, 0.78],
    shellSecondary: [0.36, 0.56, 1.0],
    shellAccent: [0.76, 1.0, 0.92],
    pulseColor: [0.34, 1.0, 0.84],
    palette: [
      '#2dd4bf',
      '#38bdf8',
      '#a78bfa',
      '#4ade80',
      '#f472b6',
      '#fbbf24',
      '#60a5fa',
      '#fb7185',
    ],
    labelColor: '#d1fae5',
    labelBg: 'rgba(5, 18, 24, 0.8)',
  },
};

export function resolveTheme(theme?: BrainViewThemePreset | Partial<BrainViewTheme>): BrainViewTheme {
  if (!theme) return BRAIN_VIEW_THEMES.hologram;
  if (typeof theme === 'string') return BRAIN_VIEW_THEMES[theme] ?? BRAIN_VIEW_THEMES.hologram;
  return { ...BRAIN_VIEW_THEMES.hologram, ...theme };
}
