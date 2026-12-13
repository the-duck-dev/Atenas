export interface CoverPreset {
  id: string;
  name: string;
  css: string;
}

export const COVER_PRESETS: CoverPreset[] = [
  {
    id: "gradient:terracotta",
    name: "Terracotta",
    css: "linear-gradient(135deg, #4e2d22 0%, #c8744d 55%, #e8a87c 100%)",
  },
  {
    id: "gradient:sage",
    name: "Botanical Sage",
    css: "linear-gradient(135deg, #1f3830 0%, #4d8a74 55%, #8ec7b0 100%)",
  },
  {
    id: "gradient:lavender",
    name: "Dusk Lavender",
    css: "linear-gradient(135deg, #322645 0%, #735c9c 55%, #b39ddb 100%)",
  },
  {
    id: "gradient:ochre",
    name: "Warm Ochre",
    css: "linear-gradient(135deg, #4b381d 0%, #b8843b 55%, #e6bc7a 100%)",
  },
  {
    id: "gradient:rose",
    name: "Dusty Rose",
    css: "linear-gradient(135deg, #452433 0%, #a3536b 55%, #d98c9f 100%)",
  },
  {
    id: "gradient:slate",
    name: "Deep Slate",
    css: "linear-gradient(135deg, #1f323d 0%, #48748c 55%, #83b0c4 100%)",
  },
  {
    id: "gradient:espresso",
    name: "Espresso Gold",
    css: "linear-gradient(135deg, #241d1a 0%, #5c4538 55%, #b88c68 100%)",
  },
  {
    id: "gradient:aurora",
    name: "Sage & Dusk",
    css: "linear-gradient(135deg, #263d38 0%, #54647a 55%, #9c7ca5 100%)",
  },
];

export function presetCssForCover(cover: string | null | undefined, fallbackSeed: string): string {
  if (cover && cover.startsWith("gradient:")) {
    const found = COVER_PRESETS.find((p) => p.id === cover);
    if (found) return found.css;
  }
  let h = 0;
  for (let i = 0; i < fallbackSeed.length; i++) {
    h = (h * 31 + fallbackSeed.charCodeAt(i)) | 0;
  }
  return COVER_PRESETS[Math.abs(h) % COVER_PRESETS.length].css;
}
