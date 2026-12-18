import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

type RGB = [number, number, number];
export function rgb(value: string): RGB {
  if (value.startsWith('#'))
    return [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16) / 255) as RGB;
  const match = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(value);
  if (!match) throw new Error(`Unsupported colour: ${value}`);
  const [, lightness, chroma, hue] = match.map(Number);
  const a = chroma! * Math.cos((hue! * Math.PI) / 180);
  const b = chroma! * Math.sin((hue! * Math.PI) / 180);
  const l = (lightness! + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness! - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness! - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return linear.map((v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)) as RGB;
}
function luminance(color: RGB): number {
  return color
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
}
export function contrast(a: RGB, b: RGB): number {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0]! + 0.05) / (values[1]! + 0.05);
}
export function tokenThemes(css: string) {
  return [':root', '.dark', "[data-theme='sgajo']"].map((selector) => {
    const block = css.slice(css.indexOf(`${selector} {`)).split('}')[0]!;
    return Object.fromEntries(
      [...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((match) => [match[1]!, match[2]!.trim()]),
    );
  });
}
/** `color-mix(in srgb, a p%, b)`: linear blend of gamma-encoded sRGB channels. */
export function mix(a: RGB, b: RGB, percent: number): RGB {
  return a.map((v, i) => (percent / 100) * v + (1 - percent / 100) * b[i]!) as RGB;
}
const TEXT_ON_TINT = ['foreground', 'muted-foreground', 'primary', 'destructive', 'ring'] as const;
/**
 * Worst text contrast on the tinted surfaces: the panel/header tint (`--tint`) carries
 * every text token (the ring is non-text, 3:1); the active tab (`--tint-active`) only
 * carries its neutral label and focus ring.
 */
function measureTints(tokens: Record<string, string>) {
  const panel = Number.parseFloat(tokens.tint!);
  const active = Number.parseFloat(tokens['tint-active']!);
  const locations = Object.keys(tokens).filter((key) => /^(area|section)-/.test(key));
  const worst = (percent: number, names: readonly string[]) =>
    Object.fromEntries(
      names.map((name) => {
        const ratios = locations.map((location) =>
          contrast(
            rgb(tokens[name]!),
            mix(rgb(tokens[location]!), rgb(tokens.background!), percent),
          ),
        );
        return [name, Math.min(...ratios)];
      }),
    );
  return {
    panel: worst(panel, TEXT_ON_TINT),
    active: worst(active, ['foreground', 'ring']),
  };
}
export function measure(css: string) {
  return tokenThemes(css).map((tokens, i) => {
    const color = (name: string) => rgb(tokens[name]!);
    const ratio = (a: string, b: string) => contrast(color(a), color(b));
    const borders = Object.keys(tokens)
      .filter((key) => /^(area|section)-/.test(key))
      .map((token) => ({
        token,
        value: tokens[token]!,
        background: ratio(token, 'background'),
        card: ratio(token, 'card'),
      }));
    const primary = color('primary');
    const background = color('background');
    // Dark-type themes use the 90% hover override (index.css); light keeps the vendored 80%.
    const opacity = i === 0 ? 0.8 : 0.9;
    const hover = primary.map(
      (v, channel) => opacity * v + (1 - opacity) * background[channel]!,
    ) as RGB;
    return {
      theme: ['light', 'dark', 'sgajo'][i]!,
      borders,
      tints: measureTints(tokens),
      primary: {
        text: ratio('primary-foreground', 'primary'),
        background: ratio('primary', 'background'),
        card: ratio('primary', 'card'),
        hoverText: contrast(color('primary-foreground'), hover),
        ringBackground: ratio('ring', 'background'),
        ringCard: ratio('ring', 'card'),
        // Sgajo replaces the vendored translucent destructive fill with an opaque one.
        ...(i === 2
          ? {
              destructiveButton: contrast(
                color('destructive'),
                mix(color('destructive'), color('card'), 10),
              ),
              destructiveHover: contrast(
                color('destructive'),
                mix(color('destructive'), color('card'), 12),
              ),
            }
          : {}),
      },
    };
  });
}
function formatRatios(ratios: Record<string, number>) {
  return Object.fromEntries(Object.entries(ratios).map(([key, value]) => [key, value.toFixed(2)]));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const css = readFileSync(new URL('../web/src/index.css', import.meta.url), 'utf8');
  for (const result of measure(css)) {
    console.log(result.theme.toUpperCase());
    for (const border of result.borders)
      console.log(
        `| \`--${border.token}\` | \`${border.value}\` | ${border.background.toFixed(2)}:1 | ${border.card.toFixed(2)}:1 |`,
      );
    console.log('TINT panel', formatRatios(result.tints.panel));
    console.log('TINT active tab', formatRatios(result.tints.active));
    console.log(
      'PRIMARY',
      Object.fromEntries(
        Object.entries(result.primary).map(([key, value]) => [key, value.toFixed(2)]),
      ),
    );
    if (
      [...Object.entries(result.tints.panel), ...Object.entries(result.tints.active)].some(
        ([key, value]) => value < (key === 'ring' ? 3 : 4.5),
      ) ||
      result.borders.length !== 9 ||
      result.borders.some((border) => border.background < 3 || border.card < 3) ||
      Object.entries(result.primary).some(
        ([key, value]) => value < (key.startsWith('ring') ? 3 : 4.5),
      )
    )
      process.exitCode = 1;
  }
}
