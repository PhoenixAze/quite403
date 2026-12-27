export type PaletteId =
  | 'obsidian'
  | 'slate'
  | 'espresso'
  | 'pine'
  | 'plum'
  | 'petrol'
  | 'stone'
  | 'nordic';

export type FontFamilyId = 'manrope' | 'inter' | 'plex' | 'lora' | 'mono' | 'system';

export type FontSizeId = 'sm' | 'md' | 'lg' | 'xl';

export type DensityId = 'compact' | 'comfortable' | 'relaxed';

export type BubbleRadiusId = 'sharp' | 'soft' | 'round';

export interface AppearancePreferences {
  paletteId: PaletteId;
  fontFamily: FontFamilyId;
  fontSize: FontSizeId;
  density: DensityId;
  bubbleRadius: BubbleRadiusId;
  liquidGlass: boolean;
  showAvatars: boolean;
  showTtl: boolean;
}

export interface ChatPalette {
  id: PaletteId;
  name: string;
  description: string;
  swatches: [string, string, string];
  vars: {
    canvas: string;
    rail: string;
    surface: string;
    elevated: string;
    border: string;
    borderStrong: string;
    ink: string;
    inkSecondary: string;
    inkMuted: string;
    selfBg: string;
    selfText: string;
    selfMuted: string;
    selfBorder: string;
    otherBg: string;
    otherText: string;
    otherBorder: string;
    accent: string;
    accentHover: string;
    accentText: string;
  };
}

export const CHAT_PALETTES: ChatPalette[] = [
  {
    id: 'obsidian',
    name: 'Obsidian',
    description: 'Neutral charcoal & soft bone',
    swatches: ['#0c0c0e', '#17171b', '#dcdce2'],
    vars: {
      canvas: '#0c0c0e',
      rail: '#09090b',
      surface: '#111114',
      elevated: '#17171b',
      border: '#232329',
      borderStrong: '#32323a',
      ink: '#ededef',
      inkSecondary: '#9a9aa4',
      inkMuted: '#6c6c76',
      selfBg: '#dcdce2',
      selfText: '#0c0c0e',
      selfMuted: '#4e4e5a',
      selfBorder: 'transparent',
      otherBg: '#15151a',
      otherText: '#ededef',
      otherBorder: '#24242c',
      accent: '#ededef',
      accentHover: '#ffffff',
      accentText: '#0c0c0e',
    },
  },
  {
    id: 'slate',
    name: 'Graphite Slate',
    description: 'Muted steel-blue dusk',
    swatches: ['#0e1116', '#1a202c', '#33455e'],
    vars: {
      canvas: '#0e1116',
      rail: '#0a0d11',
      surface: '#13171f',
      elevated: '#1a202a',
      border: '#242c38',
      borderStrong: '#354050',
      ink: '#e6ebf2',
      inkSecondary: '#96a2b4',
      inkMuted: '#667285',
      selfBg: '#2e3f56',
      selfText: '#edf2f8',
      selfMuted: '#a6b7ce',
      selfBorder: '#3b4f6b',
      otherBg: '#151a23',
      otherText: '#e6ebf2',
      otherBorder: '#262f3d',
      accent: '#c5d3e6',
      accentHover: '#dce6f3',
      accentText: '#0e1116',
    },
  },
  {
    id: 'espresso',
    name: 'Warm Espresso',
    description: 'Dark roast & muted taupe',
    swatches: ['#110e0c', '#1f1916', '#524236'],
    vars: {
      canvas: '#110e0c',
      rail: '#0d0a09',
      surface: '#161210',
      elevated: '#1f1915',
      border: '#2c241f',
      borderStrong: '#3f342c',
      ink: '#efe8e0',
      inkSecondary: '#ad9d90',
      inkMuted: '#78695d',
      selfBg: '#4c3d32',
      selfText: '#f5efe8',
      selfMuted: '#c5b4a4',
      selfBorder: '#604e40',
      otherBg: '#191512',
      otherText: '#efe8e0',
      otherBorder: '#2e2620',
      accent: '#d8c3ad',
      accentHover: '#e8d8c6',
      accentText: '#14100d',
    },
  },
  {
    id: 'pine',
    name: 'Pine Shadow',
    description: 'Deep forest & dusty sage',
    swatches: ['#0c110f', '#16201c', '#2e473c'],
    vars: {
      canvas: '#0c110f',
      rail: '#090d0b',
      surface: '#101714',
      elevated: '#16201c',
      border: '#223029',
      borderStrong: '#31443b',
      ink: '#e4ede8',
      inkSecondary: '#91a59b',
      inkMuted: '#61746b',
      selfBg: '#2b4338',
      selfText: '#ebf3ef',
      selfMuted: '#a2bdb0',
      selfBorder: '#385648',
      otherBg: '#131b17',
      otherText: '#e4ede8',
      otherBorder: '#23312b',
      accent: '#b8d1c4',
      accentHover: '#d1e4da',
      accentText: '#0c110f',
    },
  },
  {
    id: 'plum',
    name: 'Muted Plum',
    description: 'Low-saturation twilight mauve',
    swatches: ['#110e13', '#1e1822', '#47354d'],
    vars: {
      canvas: '#110e13',
      rail: '#0c0a0e',
      surface: '#16121a',
      elevated: '#1f1924',
      border: '#2d2433',
      borderStrong: '#403448',
      ink: '#ece7f0',
      inkSecondary: '#a698b0',
      inkMuted: '#73657d',
      selfBg: '#44334a',
      selfText: '#f2edf5',
      selfMuted: '#c0aec7',
      selfBorder: '#57425f',
      otherBg: '#19141d',
      otherText: '#ece7f0',
      otherBorder: '#2f2536',
      accent: '#d2bfd9',
      accentHover: '#e4d6ea',
      accentText: '#110e13',
    },
  },
  {
    id: 'petrol',
    name: 'Steel Teal',
    description: 'Calm ocean slate & petrol',
    swatches: ['#0b1113', '#141f23', '#27444c'],
    vars: {
      canvas: '#0b1113',
      rail: '#080d0f',
      surface: '#10181b',
      elevated: '#152024',
      border: '#203036',
      borderStrong: '#2f454d',
      ink: '#e3edf0',
      inkSecondary: '#8da3aa',
      inkMuted: '#5f737a',
      selfBg: '#244048',
      selfText: '#e9f3f5',
      selfMuted: '#9dbdc6',
      selfBorder: '#31535d',
      otherBg: '#121b1e',
      otherText: '#e3edf0',
      otherBorder: '#213137',
      accent: '#b4d0d6',
      accentHover: '#cee2e6',
      accentText: '#0b1113',
    },
  },
  {
    id: 'stone',
    name: 'Stone Bronze',
    description: 'Mineral olive-charcoal',
    swatches: ['#10100e', '#1c1b17', '#464133'],
    vars: {
      canvas: '#10100e',
      rail: '#0b0b0a',
      surface: '#151512',
      elevated: '#1d1c17',
      border: '#2b2922',
      borderStrong: '#3d3a30',
      ink: '#eceae3',
      inkSecondary: '#a39f92',
      inkMuted: '#706d62',
      selfBg: '#433e30',
      selfText: '#f2f0e9',
      selfMuted: '#c2bba8',
      selfBorder: '#554f3d',
      otherBg: '#181714',
      otherText: '#eceae3',
      otherBorder: '#2d2b24',
      accent: '#d2ccb8',
      accentHover: '#e4dfd0',
      accentText: '#10100e',
    },
  },
  {
    id: 'nordic',
    name: 'Nordic Dusk',
    description: 'Soft matte fjord night',
    swatches: ['#101318', '#1b2029', '#364254'],
    vars: {
      canvas: '#101318',
      rail: '#0b0e12',
      surface: '#151920',
      elevated: '#1c212b',
      border: '#272e3b',
      borderStrong: '#384252',
      ink: '#e5e9f0',
      inkSecondary: '#98a2b3',
      inkMuted: '#687385',
      selfBg: '#323f52',
      selfText: '#eef2f7',
      selfMuted: '#aebad0',
      selfBorder: '#42526a',
      otherBg: '#171b23',
      otherText: '#e5e9f0',
      otherBorder: '#29303d',
      accent: '#c2cddb',
      accentHover: '#d8e0ea',
      accentText: '#101318',
    },
  },
];

export const FONT_OPTIONS: Array<{
  id: FontFamilyId;
  label: string;
  sample: string;
  stack: string;
}> = [
  {
    id: 'manrope',
    label: 'Manrope',
    sample: 'Clean geometric',
    stack: '"Manrope", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  },
  {
    id: 'inter',
    label: 'Inter',
    sample: 'Crisp UI sans',
    stack: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  },
  {
    id: 'plex',
    label: 'IBM Plex',
    sample: 'Humanist neutral',
    stack: '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  },
  {
    id: 'lora',
    label: 'Lora',
    sample: 'Warm editorial serif',
    stack: '"Lora", Georgia, "Times New Roman", serif',
  },
  {
    id: 'mono',
    label: 'JetBrains Mono',
    sample: 'Terminal monospace',
    stack: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
  },
  {
    id: 'system',
    label: 'System',
    sample: 'Device default',
    stack: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  },
];

export const FONT_SIZE_OPTIONS: Array<{
  id: FontSizeId;
  label: string;
  px: string;
  lineHeight: string;
}> = [
  { id: 'sm', label: 'Small', px: '13px', lineHeight: '1.5' },
  { id: 'md', label: 'Default', px: '14px', lineHeight: '1.55' },
  { id: 'lg', label: 'Large', px: '16px', lineHeight: '1.55' },
  { id: 'xl', label: 'Extra', px: '18px', lineHeight: '1.5' },
];

export const DENSITY_OPTIONS: Array<{ id: DensityId; label: string }> = [
  { id: 'compact', label: 'Compact' },
  { id: 'comfortable', label: 'Comfortable' },
  { id: 'relaxed', label: 'Relaxed' },
];

export const RADIUS_OPTIONS: Array<{
  id: BubbleRadiusId;
  label: string;
  radius: string;
  tail: string;
}> = [
  { id: 'sharp', label: 'Sharp', radius: '8px', tail: '3px' },
  { id: 'soft', label: 'Soft', radius: '16px', tail: '4px' },
  { id: 'round', label: 'Round', radius: '22px', tail: '6px' },
];

export const APPEARANCE_STORAGE_KEY = 'quite.appearance.v1';

export const DEFAULT_APPEARANCE: AppearancePreferences = {
  paletteId: 'obsidian',
  fontFamily: 'manrope',
  fontSize: 'md',
  density: 'comfortable',
  bubbleRadius: 'soft',
  liquidGlass: true,
  showAvatars: true,
  showTtl: true,
};

export function getPaletteById(id: PaletteId): ChatPalette {
  return CHAT_PALETTES.find((p) => p.id === id) ?? CHAT_PALETTES[0];
}

export function getFontById(id: FontFamilyId) {
  return FONT_OPTIONS.find((f) => f.id === id) ?? FONT_OPTIONS[0];
}

export function getFontSizeById(id: FontSizeId) {
  return FONT_SIZE_OPTIONS.find((s) => s.id === id) ?? FONT_SIZE_OPTIONS[1];
}

export function getRadiusById(id: BubbleRadiusId) {
  return RADIUS_OPTIONS.find((r) => r.id === id) ?? RADIUS_OPTIONS[1];
}

export function loadAppearance(): AppearancePreferences {
  try {
    const raw = globalThis.localStorage?.getItem(APPEARANCE_STORAGE_KEY);
    if (!raw) return DEFAULT_APPEARANCE;
    const parsed = JSON.parse(raw) as Partial<AppearancePreferences>;
    return {
      paletteId: CHAT_PALETTES.some((p) => p.id === parsed.paletteId)
        ? (parsed.paletteId as PaletteId)
        : DEFAULT_APPEARANCE.paletteId,
      fontFamily: FONT_OPTIONS.some((f) => f.id === parsed.fontFamily)
        ? (parsed.fontFamily as FontFamilyId)
        : DEFAULT_APPEARANCE.fontFamily,
      fontSize: FONT_SIZE_OPTIONS.some((s) => s.id === parsed.fontSize)
        ? (parsed.fontSize as FontSizeId)
        : DEFAULT_APPEARANCE.fontSize,
      density: DENSITY_OPTIONS.some((d) => d.id === parsed.density)
        ? (parsed.density as DensityId)
        : DEFAULT_APPEARANCE.density,
      bubbleRadius: RADIUS_OPTIONS.some((r) => r.id === parsed.bubbleRadius)
        ? (parsed.bubbleRadius as BubbleRadiusId)
        : DEFAULT_APPEARANCE.bubbleRadius,
      liquidGlass:
        typeof parsed.liquidGlass === 'boolean'
          ? parsed.liquidGlass
          : DEFAULT_APPEARANCE.liquidGlass,
      showAvatars:
        typeof parsed.showAvatars === 'boolean'
          ? parsed.showAvatars
          : DEFAULT_APPEARANCE.showAvatars,
      showTtl:
        typeof parsed.showTtl === 'boolean' ? parsed.showTtl : DEFAULT_APPEARANCE.showTtl,
    };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

export function saveAppearance(prefs: AppearancePreferences): void {
  try {
    globalThis.localStorage?.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or private mode failures
  }
}

export function applyAppearanceToDocument(prefs: AppearancePreferences): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const palette = getPaletteById(prefs.paletteId);
  const font = getFontById(prefs.fontFamily);
  const size = getFontSizeById(prefs.fontSize);
  const radius = getRadiusById(prefs.bubbleRadius);

  root.dataset.palette = palette.id;
  root.dataset.glass = prefs.liquidGlass ? 'glass' : 'simple';
  root.style.setProperty('--q-canvas', palette.vars.canvas);
  root.style.setProperty('--q-rail', palette.vars.rail);
  root.style.setProperty('--q-surface', palette.vars.surface);
  root.style.setProperty('--q-elevated', palette.vars.elevated);
  root.style.setProperty('--q-border', palette.vars.border);
  root.style.setProperty('--q-border-strong', palette.vars.borderStrong);
  root.style.setProperty('--q-ink', palette.vars.ink);
  root.style.setProperty('--q-ink-secondary', palette.vars.inkSecondary);
  root.style.setProperty('--q-ink-muted', palette.vars.inkMuted);
  root.style.setProperty('--q-self-bg', palette.vars.selfBg);
  root.style.setProperty('--q-self-text', palette.vars.selfText);
  root.style.setProperty('--q-self-muted', palette.vars.selfMuted);
  root.style.setProperty('--q-self-border', palette.vars.selfBorder);
  root.style.setProperty('--q-other-bg', palette.vars.otherBg);
  root.style.setProperty('--q-other-text', palette.vars.otherText);
  root.style.setProperty('--q-other-border', palette.vars.otherBorder);
  root.style.setProperty('--q-accent', palette.vars.accent);
  root.style.setProperty('--q-accent-hover', palette.vars.accentHover);
  root.style.setProperty('--q-accent-text', palette.vars.accentText);
  root.style.setProperty('--q-chat-font', font.stack);
  root.style.setProperty('--q-chat-size', size.px);
  root.style.setProperty('--q-chat-line-height', size.lineHeight);
  root.style.setProperty('--q-bubble-radius', radius.radius);
  root.style.setProperty('--q-bubble-tail', radius.tail);
}
