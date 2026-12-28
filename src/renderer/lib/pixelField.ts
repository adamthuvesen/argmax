// Shared primitives for accent-tinted pixel effects. Kept engine-agnostic and
// cheap: no allocation in the hot path, colors resolved live from CSS tokens
// so every field tracks the user's theme and accent.

export type Rgb = { r: number; g: number; b: number };

let colorContext: CanvasRenderingContext2D | null | undefined;

function parseRgb(value: string): Rgb {
  const match = value.match(/(\d+(?:\.\d+)?)/g);
  if (!match || match.length < 3) return { r: 90, g: 143, b: 114 };
  return { r: Number(match[0]), g: Number(match[1]), b: Number(match[2]) };
}

// Read a CSS custom property as a concrete rgb triple. A throwaway probe with
// `color: var(--x)` resolves the whole var() chain the same way in every engine
// — more reliable than getPropertyValue, which can hand back the raw `var(...)`.
export function readColorToken(varName: string, host: HTMLElement): Rgb {
  const probe = document.createElement("span");
  probe.style.cssText = `position:absolute;visibility:hidden;color:var(${varName})`;
  host.appendChild(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  if (/^rgba?\(/.test(color)) return parseRgb(color);

  // Mixed surface tokens can resolve to color(srgb ...) or oklab(...).
  // Let the browser convert them to sRGB bytes, as it does when painting CSS.
  if (colorContext === undefined) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    colorContext = canvas.getContext("2d", { willReadFrequently: true });
  }
  if (!colorContext) return parseRgb(color);
  colorContext.clearRect(0, 0, 1, 1);
  colorContext.fillStyle = color;
  colorContext.fillRect(0, 0, 1, 1);
  const [r, g, b] = colorContext.getImageData(0, 0, 1, 1).data;
  return { r, g, b };
}

// Relative luminance, 0..1. Every field weighs its accent against the surface
// it sits on, because the same alpha lands very differently on ink and paper.
export function luminance({ r, g, b }: Rgb): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

// Stable per-cell hash → 0..1. Used both for mosaic jitter and as the lattice
// for the value noise below. Cheap, no allocation.
export function hash(c: number, r: number): number {
  const n = Math.sin(c * 127.1 + r * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

// Smooth value noise on an integer lattice. Sampling its x-coordinate against
// time makes the whole field translate horizontally — a current of pixels
// flowing left→right rather than 2D blobs drifting in place.
export function vnoise(x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi);
  const b = hash(xi + 1, yi);
  const c = hash(xi, yi + 1);
  const d = hash(xi + 1, yi + 1);
  return lerp(lerp(a, b, u), lerp(c, d, u), v);
}
