import { ColorSchemes } from 'places-shared/track';

export function normalizeHexColor(value: string): string | null {
  return ColorSchemes.normalizeHexColor(value);
}

export function parseHexColorList(value: string): string[] {
  return ColorSchemes.parseHeatmapColorStops(value);
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(normalizeHexColor(hex) ?? '');

  return result ? {
    r: parseInt(result[1], 16),
    g: parseInt(result[2], 16),
    b: parseInt(result[3], 16)
  } : { r: 0, g: 0, b: 0 };
}

export function rgbToHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map(x => {
    const hex = x.toString(16);

    return hex.length === 1 ? '0' + hex : hex;
  }).join('');
}

export function hexToRgba(hex: string, alpha: number): string {
  const rgb = hexToRgb(hex);

  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`;
}

export function convertColorToRgba(color: string, alpha: number): string {
  if (color.startsWith('rgba')) {
    return color;
  }

  if (color.startsWith('rgb(')) {
    const rgbValues = color.match(/\d+/g);

    if (rgbValues && rgbValues.length === 3) {
      return `rgba(${rgbValues[0]}, ${rgbValues[1]}, ${rgbValues[2]}, ${alpha})`;
    }
  }

  if (color.startsWith('#')) {
    return hexToRgba(color, alpha);
  }

  return color;
}

export function interpolateColor(color1: string, color2: string, ratio: number): string {
  const c1 = hexToRgb(color1);
  const c2 = hexToRgb(color2);

  const r = Math.round(c1.r + (c2.r - c1.r) * ratio);
  const g = Math.round(c1.g + (c2.g - c1.g) * ratio);
  const b = Math.round(c1.b + (c2.b - c1.b) * ratio);

  return rgbToHex(r, g, b);
}
