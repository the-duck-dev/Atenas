export interface ColorPalette {
  id: string;
  name: string;
  mode: "dark" | "light";
  description: string;
  vars: {
    bg: string;
    bgElev: string;
    bgCard: string;
    bgHover: string;
    border: string;
    text: string;
    muted: string;
    accent: string;
    accentSoft: string;
    sage: string;
    lavender: string;
    rose: string;
  };
}

export const COLOR_PALETTES: ColorPalette[] = [
  {
    id: "warm-obsidian",
    name: "Warm Obsidian",
    mode: "dark",
    description: "Warm charcoal with terracotta & botanical sage",
    vars: {
      bg: "#181716",
      bgElev: "#201e1c",
      bgCard: "#252220",
      bgHover: "#2d2926",
      border: "#332e2a",
      text: "#f3efea",
      muted: "#a69e95",
      accent: "#e08a5e",
      accentSoft: "#f2b880",
      sage: "#7bc4a4",
      lavender: "#b39ddb",
      rose: "#e57373",
    },
  },
  {
    id: "midnight-slate",
    name: "Midnight Slate",
    mode: "dark",
    description: "Deep slate navy with crisp sky blue accents",
    vars: {
      bg: "#0f172a",
      bgElev: "#151f36",
      bgCard: "#1b2742",
      bgHover: "#243252",
      border: "#2d3c5e",
      text: "#f1f5f9",
      muted: "#94a3b8",
      accent: "#38bdf8",
      accentSoft: "#7dd3fc",
      sage: "#4ade80",
      lavender: "#a78bfa",
      rose: "#fb7185",
    },
  },
  {
    id: "forest-pine",
    name: "Forest Pine",
    mode: "dark",
    description: "Deep botanical evergreen with emerald sage highlights",
    vars: {
      bg: "#121916",
      bgElev: "#18221e",
      bgCard: "#1e2a25",
      bgHover: "#26352f",
      border: "#2f4039",
      text: "#edf5f0",
      muted: "#95aba0",
      accent: "#52b788",
      accentSoft: "#80d4ad",
      sage: "#74c69d",
      lavender: "#a3b8d9",
      rose: "#e58a8a",
    },
  },
  {
    id: "rose-charcoal",
    name: "Dusk Rose",
    mode: "dark",
    description: "Velvet plum charcoal with soft rose & lavender",
    vars: {
      bg: "#191519",
      bgElev: "#211b21",
      bgCard: "#282129",
      bgHover: "#332a34",
      border: "#3f3440",
      text: "#f5eef5",
      muted: "#b09fb0",
      accent: "#e07a9a",
      accentSoft: "#f3a8bf",
      sage: "#7bc4a4",
      lavender: "#c4a7e7",
      rose: "#eb6f92",
    },
  },
  {
    id: "parchment-light",
    name: "Parchment Light",
    mode: "light",
    description: "Warm Notion-style paper canvas with deep terracotta",
    vars: {
      bg: "#fbfaf7",
      bgElev: "#f3f0e8",
      bgCard: "#ffffff",
      bgHover: "#eae5d9",
      border: "#dfd9cc",
      text: "#24211e",
      muted: "#6e675f",
      accent: "#c96a3b",
      accentSoft: "#a85227",
      sage: "#2f855a",
      lavender: "#6b46c1",
      rose: "#c53030",
    },
  },
  {
    id: "crisp-light",
    name: "Studio Light",
    mode: "light",
    description: "Clean bright workspace with cobalt blue accents",
    vars: {
      bg: "#ffffff",
      bgElev: "#f4f6f9",
      bgCard: "#ffffff",
      bgHover: "#e9eef5",
      border: "#d8e0eb",
      text: "#0f172a",
      muted: "#5b677a",
      accent: "#2563eb",
      accentSoft: "#1d4ed8",
      sage: "#16a34a",
      lavender: "#7c3aed",
      rose: "#dc2626",
    },
  },
];

export interface FontOption {
  id: string;
  label: string;
  css: string;
}

export const UI_FONT_OPTIONS: FontOption[] = [
  {
    id: "inter",
    label: "Inter / System Sans",
    css: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  },
  {
    id: "segoe",
    label: "Humanist Sans (Segoe / Verdana)",
    css: '"Segoe UI", "Trebuchet MS", Verdana, sans-serif',
  },
  {
    id: "serif",
    label: "Editorial Serif (Georgia)",
    css: 'Georgia, "Iowan Old Style", "Palatino Linotype", serif',
  },
  {
    id: "mono",
    label: "Technical Mono",
    css: '"JetBrains Mono", "Cascadia Code", Consolas, ui-monospace, monospace',
  },
];

export const MONO_FONT_OPTIONS: FontOption[] = [
  {
    id: "jetbrains",
    label: "JetBrains / Cascadia Mono",
    css: '"JetBrains Mono", "Cascadia Code", Consolas, ui-monospace, monospace',
  },
  {
    id: "consolas",
    label: "Consolas / Courier",
    css: 'Consolas, "Courier New", monospace',
  },
  {
    id: "system-mono",
    label: "System Monospace",
    css: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
  },
];

export interface AppearanceSettings {
  paletteId: string;
  customAccent: string | null;
  uiFontId: string;
  editorFontId: string;
  monoFontId: string;
  editorFontSize: number;
  uiFontSize: number;
}

export interface ShortcutSettings {
  newTab: string;
  closeTab: string;
  focusLastTab: string;
  toggleSource: string;
  openSettings: string;
  newNote: string;
  focusSearch: string;
}

export interface UiSettings {
  appearance: AppearanceSettings;
  shortcuts: ShortcutSettings;
}

export const DEFAULT_UI_SETTINGS: UiSettings = {
  appearance: {
    paletteId: "warm-obsidian",
    customAccent: null,
    uiFontId: "inter",
    editorFontId: "inter",
    monoFontId: "jetbrains",
    editorFontSize: 15,
    uiFontSize: 14,
  },
  shortcuts: {
    newTab: "Ctrl+T",
    closeTab: "Ctrl+W",
    focusLastTab: "Ctrl+0",
    toggleSource: "Ctrl+E",
    openSettings: "Ctrl+,",
    newNote: "Ctrl+N",
    focusSearch: "Ctrl+K",
  },
};

const STORAGE_KEY = "atenas.uiSettings.v1";

export function loadUiSettings(): UiSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_UI_SETTINGS);
    const parsed = JSON.parse(raw) as Partial<UiSettings>;
    return {
      appearance: {
        ...DEFAULT_UI_SETTINGS.appearance,
        ...(parsed.appearance ?? {}),
      },
      shortcuts: {
        ...DEFAULT_UI_SETTINGS.shortcuts,
        ...(parsed.shortcuts ?? {}),
      },
    };
  } catch {
    return structuredClone(DEFAULT_UI_SETTINGS);
  }
}

export function saveUiSettings(settings: UiSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota errors
  }
  applyAppearance(settings.appearance);
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "").trim();
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean;
  if (full.length !== 6) return `rgba(224, 138, 94, ${alpha})`;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  if ([r, g, b].some((n) => Number.isNaN(n))) {
    return `rgba(224, 138, 94, ${alpha})`;
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function applyAppearance(appearance: AppearanceSettings): void {
  const palette =
    COLOR_PALETTES.find((p) => p.id === appearance.paletteId) ?? COLOR_PALETTES[0];
  const accent = appearance.customAccent || palette.vars.accent;
  const accentSoft = appearance.customAccent
    ? appearance.customAccent
    : palette.vars.accentSoft;
  const uiFont =
    UI_FONT_OPTIONS.find((f) => f.id === appearance.uiFontId) ?? UI_FONT_OPTIONS[0];
  const editorFont =
    UI_FONT_OPTIONS.find((f) => f.id === appearance.editorFontId) ?? UI_FONT_OPTIONS[0];
  const monoFont =
    MONO_FONT_OPTIONS.find((f) => f.id === appearance.monoFontId) ??
    MONO_FONT_OPTIONS[0];

  const root = document.documentElement;
  root.style.colorScheme = palette.mode;
  root.style.setProperty("--bg", palette.vars.bg);
  root.style.setProperty("--bg-elev", palette.vars.bgElev);
  root.style.setProperty("--bg-card", palette.vars.bgCard);
  root.style.setProperty("--bg-hover", palette.vars.bgHover);
  root.style.setProperty("--border", palette.vars.border);
  root.style.setProperty("--text", palette.vars.text);
  root.style.setProperty("--muted", palette.vars.muted);
  root.style.setProperty("--accent", accent);
  root.style.setProperty("--accent-soft", accentSoft);
  root.style.setProperty("--accent-dim", hexToRgba(accent, 0.16));
  root.style.setProperty("--sage", palette.vars.sage);
  root.style.setProperty("--sage-dim", hexToRgba(palette.vars.sage, 0.14));
  root.style.setProperty("--lavender", palette.vars.lavender);
  root.style.setProperty("--lavender-dim", hexToRgba(palette.vars.lavender, 0.14));
  root.style.setProperty("--rose", palette.vars.rose);
  root.style.setProperty("--font-ui", uiFont.css);
  root.style.setProperty("--font-editor", editorFont.css);
  root.style.setProperty("--font-mono", monoFont.css);
  root.style.setProperty("--editor-font-size", `${appearance.editorFontSize}px`);
  root.style.setProperty("--ui-font-size", `${appearance.uiFontSize}px`);
}

export function normalizeKeyCombo(combo: string): string {
  return combo
    .split("+")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean)
    .join("+");
}

export function matchesShortcut(e: KeyboardEvent, combo: string): boolean {
  if (!combo) return false;
  const parts = combo
    .split("+")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) return false;

  const needCtrl = parts.includes("ctrl") || parts.includes("mod");
  const needAlt = parts.includes("alt");
  const needShift = parts.includes("shift");
  const keyToken = parts.find(
    (p) => p !== "ctrl" && p !== "mod" && p !== "alt" && p !== "shift"
  );
  if (!keyToken) return false;

  const hasCtrl = e.ctrlKey || e.metaKey;
  if (hasCtrl !== needCtrl) return false;
  if (e.altKey !== needAlt) return false;
  if (e.shiftKey !== needShift) return false;

  const pressed = e.key.toLowerCase();
  if (pressed === keyToken) return true;
  if (keyToken.length === 1 && e.code === `Key${keyToken.toUpperCase()}`) return true;
  if (keyToken.length === 1 && e.code === `Digit${keyToken}`) return true;
  return false;
}

export function eventToShortcutString(e: KeyboardEvent): string | null {
  const ignored = new Set(["Control", "Shift", "Alt", "Meta", "Dead"]);
  if (ignored.has(e.key)) return null;

  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");

  let keyName = e.key;
  if (keyName === " ") keyName = "Space";
  else if (keyName.length === 1) keyName = keyName.toUpperCase();

  parts.push(keyName);
  return parts.join("+");
}
