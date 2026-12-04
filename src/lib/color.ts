/**
 * Colour arithmetic, for the one job in this app that needs it: deciding
 * whether a colour a host typed is legible, and making it legible if it is not.
 *
 * This file is maths, not design. It holds no palette entry and makes no
 * choice about what the app looks like — `globals.css` owns that, and
 * `lib/event-theme` owns the policy that uses these functions. The rule in
 * `globals.css` against colour literals outside its own `:root` blocks still
 * stands; the two or three literals that exist here and in `event-theme` are
 * the documented exception, because a host's accent is arbitrary and what sits
 * on it therefore has to be *computed* rather than chosen.
 */

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** `#rrggbb` to 0–255 channels. The input is assumed already validated. */
export function hexToRgb(hex: string): Rgb {
  const h = hex.replace(/^#/, "");
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  };
}

function clamp255(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

export function rgbToHex({ r, g, b }: Rgb): string {
  return `#${[r, g, b]
    .map((c) => clamp255(c).toString(16).padStart(2, "0"))
    .join("")}`;
}

/** One sRGB channel, 0–255, linearised as WCAG 2.x defines it. */
function linearise(channel: number): number {
  const srgb = channel / 255;
  return srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
}

/** WCAG 2.x relative luminance of an `#rrggbb` colour. */
export function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  return (
    0.2126 * linearise(r) + 0.7152 * linearise(g) + 0.0722 * linearise(b)
  );
}

/**
 * The WCAG contrast ratio between two `#rrggbb` colours, 1 to 21.
 *
 * Order does not matter: the lighter of the two is always the numerator.
 */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Mix `hex` toward `target` by `amount` (0 = unchanged, 1 = target). */
function mix(hex: string, target: Rgb, amount: number): string {
  const { r, g, b } = hexToRgb(hex);
  return rgbToHex({
    r: r + (target.r - r) * amount,
    g: g + (target.g - g) * amount,
    b: b + (target.b - b) * amount,
  });
}

const BLACK: Rgb = { r: 0, g: 0, b: 0 };
const WHITE: Rgb = { r: 255, g: 255, b: 255 };

/**
 * `hex`, darkened or lightened just enough to clear `target` contrast against
 * `surface` — and returned unchanged when it already does.
 *
 * The direction is decided by the surface, not by the colour: on a light
 * surface the only way out is down, and on a dark surface the only way out is
 * up. That makes contrast monotonic in the mix amount, which is what lets this
 * binary-search it, and it means the result is always reachable — the extreme
 * in either direction is black or white against the other, which is 21:1.
 *
 * Mixing toward black or white in sRGB keeps the hue recognisably the host's.
 * A pale yellow comes back as a darker yellow on a white page, not as grey and
 * not as the palette's purple: still their colour, still their mistake to look
 * at, but now something a sighted keyboard user can see and a low-vision guest
 * can find.
 */
export function withMinimumContrast(
  hex: string,
  surface: string,
  target: number,
): string {
  if (contrastRatio(hex, surface) >= target) return hex;

  const toward = relativeLuminance(surface) > 0.5 ? BLACK : WHITE;

  // 8 steps resolves the 0–1 mix to under half a percent, which is finer than
  // the 8-bit channels being mixed can represent anyway.
  let low = 0;
  let high = 1;
  for (let i = 0; i < 8; i += 1) {
    const middle = (low + high) / 2;
    if (contrastRatio(mix(hex, toward, middle), surface) >= target) {
      high = middle;
    } else {
      low = middle;
    }
  }

  const result = mix(hex, toward, high);
  // Rounding to 8-bit channels can land a hair under the target; nudge rather
  // than return something that fails the check this function exists to pass.
  return contrastRatio(result, surface) >= target
    ? result
    : mix(hex, toward, 1);
}

/**
 * `oklch(L C H)` to `#rrggbb`.
 *
 * Every colour in `globals.css` is oklch and every contrast calculation in
 * WCAG 2.x is sRGB, so something has to convert. This is only used by the
 * tests, which read the palette out of `globals.css` and check that the
 * surface constants in `lib/event-theme` still match it — the palette moving
 * without those constants moving is exactly the silent regression that would
 * make the contrast guarantee a lie.
 *
 * Out-of-gamut results are clipped per channel, which is what a browser does.
 */
export function oklchToHex(l: number, c: number, hDegrees: number): string {
  const h = (hDegrees * Math.PI) / 180;
  const a = c * Math.cos(h);
  const b = c * Math.sin(h);

  const lCubed = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const mCubed = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const sCubed = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;

  const linear = [
    4.0767416621 * lCubed - 3.3077115913 * mCubed + 0.2309699292 * sCubed,
    -1.2684380046 * lCubed + 2.6097574011 * mCubed - 0.3413193965 * sCubed,
    -0.0041960863 * lCubed - 0.7034186147 * mCubed + 1.707614701 * sCubed,
  ];

  const [r, g, bb] = linear.map((channel) => {
    const clamped = Math.max(0, Math.min(1, channel));
    const encoded =
      clamped <= 0.0031308
        ? clamped * 12.92
        : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
    return encoded * 255;
  });

  return rgbToHex({ r, g, b: bb });
}
