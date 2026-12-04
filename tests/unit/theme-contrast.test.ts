import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  AA_NON_TEXT_CONTRAST,
  AA_TEXT_CONTRAST,
  DARK_SURFACE,
  LIGHT_SURFACE,
  ON_DARK_ACCENT,
  ON_LIGHT_ACCENT,
  onAccent,
  useEventTheme,
} from "@/lib/event-theme";
import { contrastRatio, oklchToHex, relativeLuminance } from "@/lib/color";

/**
 * The contrast half of the WCAG 2.2 AA audit (KAN-22).
 *
 * axe cannot do this job here: the pages are rendered to markup with no
 * stylesheet attached, so there are no computed colours to measure and its
 * `color-contrast` rule is switched off (see `tests/helpers/axe`). These
 * assertions work the other way round — from the token values and the
 * host-chosen accent, through the same arithmetic WCAG specifies — and so they
 * check the thing axe in a real browser would only check for the one colour
 * that happened to be on screen.
 *
 * The claim under test is the one `lib/event-theme` makes: **a host cannot
 * make their own invitation unreadable; the worst they can do is an ugly
 * button.** KAN-23 is adding the host-facing colour field, so that claim is
 * about to be load-bearing for real. It is tested against colours chosen to
 * break it, and then against every colour there is.
 */

/** Deliberately hostile choices, and what makes each one hostile. */
const HOSTILE = [
  { hex: "#ffffff", why: "pure white — the same colour as the card" },
  { hex: "#fffff0", why: "ivory, a hair off the card" },
  { hex: "#ffffcc", why: "pale yellow, the classic unreadable accent" },
  { hex: "#808080", why: "mid grey — equidistant from black and white" },
  { hex: "#767676", why: "the grey that is exactly 4.5:1 on white" },
  { hex: "#000000", why: "pure black — the dark-mode version of the problem" },
  { hex: "#0a0a0f", why: "near-black, a hair off the dark card" },
  { hex: "#ffff00", why: "maximum-luminance saturated yellow" },
  { hex: "#00ff00", why: "the brightest hue in sRGB" },
  { hex: "#0000ff", why: "the darkest hue in sRGB" },
  { hex: "#ff00ff", why: "saturated magenta, awkward in both schemes" },
  { hex: "#7c3aed", why: "the palette's own accent, as a control" },
];

describe("text on a host's accent", () => {
  /**
   * The derivation picks whichever of white or near-black reads better on the
   * accent. That is not obviously enough — "better of two bad options" is
   * still bad — so this is the proof that it is.
   *
   * The two candidates sit at opposite ends of the luminance range, so as a
   * colour gets too light for white it is getting better for black. The worst
   * case is the colour where the two are equal, which is a relative luminance
   * of 0.179 and a ratio of 4.58:1. That clears 4.5:1, which is why no clamp
   * is applied to `--primary` and the host's colour survives intact.
   */
  it.each(HOSTILE)("clears 4.5:1 on $hex ($why)", ({ hex }) => {
    const ratio = contrastRatio(onAccent(hex), hex);
    expect(ratio).toBeGreaterThanOrEqual(AA_TEXT_CONTRAST);
  });

  it("clears 4.5:1 for every colour in sRGB, not just the ones we thought of", () => {
    let worst = { hex: "", ratio: Infinity };

    // Every 8th value per channel: 32^3 = 32,768 colours, which covers the
    // cube finely enough that the true worst case cannot hide between samples
    // — one step of 8 moves the ratio by well under 0.1.
    for (let r = 0; r < 256; r += 8) {
      for (let g = 0; g < 256; g += 8) {
        for (let b = 0; b < 256; b += 8) {
          const hex = `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
          const ratio = contrastRatio(onAccent(hex), hex);
          if (ratio < worst.ratio) worst = { hex, ratio };
        }
      }
    }

    expect(
      worst.ratio,
      `worst accent in sRGB is ${worst.hex} at ${worst.ratio.toFixed(2)}:1`,
    ).toBeGreaterThanOrEqual(AA_TEXT_CONTRAST);
    // And it is the mid-tone the maths predicts, not an edge of the cube.
    expect(relativeLuminance(worst.hex)).toBeGreaterThan(0.1);
    expect(relativeLuminance(worst.hex)).toBeLessThan(0.3);
  });

  it("uses white on a dark accent and near-black on a pale one", () => {
    expect(useEventTheme("#7c3aed")["--primary-foreground"]).toBe(
      ON_DARK_ACCENT,
    );
    expect(useEventTheme("#ffe066")["--primary-foreground"]).toBe(
      ON_LIGHT_ACCENT,
    );
  });
});

/**
 * The half that was broken. `--ring` was the host's raw colour, and the ring is
 * the only thing telling a keyboard user where they are: a pale yellow gave
 * 1.08:1 against the card and pure white gave 1.00:1. Invisible.
 */
describe("the accent as a boundary — focus rings, borders, the chosen dial", () => {
  /**
   * The clamp targets one surface per scheme — the darkest light one and the
   * lightest dark one — on the argument that the other is then easier. These
   * are that other one, so the argument is checked rather than trusted: a
   * boundary appears on both, and the palette block below asserts that both
   * of these four values still match `globals.css`.
   */
  const ALSO = {
    light: "#ffffff", // --card, light
    dark: "#0f0f12", //  --background, dark
  };

  it.each(HOSTILE)(
    "clears 3:1 on both light surfaces for $hex ($why)",
    ({ hex }) => {
      const safe = useEventTheme(hex)["--accent-safe-light"];
      expect(contrastRatio(safe, LIGHT_SURFACE)).toBeGreaterThanOrEqual(
        AA_NON_TEXT_CONTRAST,
      );
      expect(contrastRatio(safe, ALSO.light)).toBeGreaterThanOrEqual(
        AA_NON_TEXT_CONTRAST,
      );
    },
  );

  it.each(HOSTILE)(
    "clears 3:1 on both dark surfaces for $hex ($why)",
    ({ hex }) => {
      const safe = useEventTheme(hex)["--accent-safe-dark"];
      expect(contrastRatio(safe, DARK_SURFACE)).toBeGreaterThanOrEqual(
        AA_NON_TEXT_CONTRAST,
      );
      expect(contrastRatio(safe, ALSO.dark)).toBeGreaterThanOrEqual(
        AA_NON_TEXT_CONTRAST,
      );
    },
  );

  it("clears 3:1 on every surface in both schemes, for every colour in sRGB", () => {
    let worstLight = { hex: "", ratio: Infinity };
    let worstDark = { hex: "", ratio: Infinity };

    for (let r = 0; r < 256; r += 16) {
      for (let g = 0; g < 256; g += 16) {
        for (let b = 0; b < 256; b += 16) {
          const hex = `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
          const theme = useEventTheme(hex);
          const light = Math.min(
            contrastRatio(theme["--accent-safe-light"], LIGHT_SURFACE),
            contrastRatio(theme["--accent-safe-light"], ALSO.light),
          );
          const dark = Math.min(
            contrastRatio(theme["--accent-safe-dark"], DARK_SURFACE),
            contrastRatio(theme["--accent-safe-dark"], ALSO.dark),
          );
          if (light < worstLight.ratio) worstLight = { hex, ratio: light };
          if (dark < worstDark.ratio) worstDark = { hex, ratio: dark };
        }
      }
    }

    expect(
      worstLight.ratio,
      `worst on the light card: ${worstLight.hex} at ${worstLight.ratio.toFixed(2)}:1`,
    ).toBeGreaterThanOrEqual(AA_NON_TEXT_CONTRAST);
    expect(
      worstDark.ratio,
      `worst on the dark card: ${worstDark.hex} at ${worstDark.ratio.toFixed(2)}:1`,
    ).toBeGreaterThanOrEqual(AA_NON_TEXT_CONTRAST);
  });

  it("leaves a colour that already passes exactly as the host typed it", () => {
    // The palette's own accent, and a mid-tone red. Neither needs help, and a
    // clamp that moved them would be changing a host's colour for nothing.
    for (const hex of ["#7c3aed", "#b91c1c"]) {
      const theme = useEventTheme(hex);
      expect(theme["--accent-safe-light"]).toBe(hex);
      expect(theme["--primary"]).toBe(hex);
    }
  });

  it("keeps the hue, so a host's pale yellow comes back as a darker yellow", () => {
    const safe = useEventTheme("#ffffcc")["--accent-safe-light"];
    const { r, g, b } = {
      r: parseInt(safe.slice(1, 3), 16),
      g: parseInt(safe.slice(3, 5), 16),
      b: parseInt(safe.slice(5, 7), 16),
    };
    // Still yellow: red and green together, blue behind them.
    expect(r).toBeGreaterThan(b);
    expect(g).toBeGreaterThan(b);
    expect(Math.abs(r - g)).toBeLessThan(16);
  });

  it("points --ring at the scheme-switched variable rather than a colour", () => {
    // A `style` attribute cannot hold a media query, so the ring has to be a
    // reference and `globals.css` has to resolve it. If this ever becomes a
    // literal again, dark mode gets the light-mode ring.
    expect(useEventTheme("#ffffcc")["--ring"]).toBe("var(--accent-safe)");
  });

  it("still emits nothing at all when the event has no colour", () => {
    expect(useEventTheme(null)).toEqual({});
    expect(useEventTheme("chartreuse")).toEqual({});
  });
});

/**
 * The surface constants in `lib/event-theme` are a copy of two palette entries,
 * converted out of oklch. A copy can go stale, and if it does the guarantee
 * above becomes a guarantee about a colour the app no longer uses — which is
 * the worst kind of failure, because every test still passes.
 *
 * So the palette is read back out of `globals.css` here and compared.
 */
describe("the surface constants still match the palette", () => {
  const css = readFileSync(
    fileURLToPath(new URL("../../src/app/globals.css", import.meta.url)),
    "utf8",
  );

  /**
   * The clamp darkens in light mode and lightens in dark mode, so the surface
   * worth clamping against is the darkest light one and the lightest dark one
   * — `--background` and `--card` respectively, not `--card` twice.
   */
  it("LIGHT_SURFACE is --background from the light :root block", () => {
    expect(token("background", 0)).toBe(LIGHT_SURFACE);
  });

  it("DARK_SURFACE is --card from the dark :root block", () => {
    expect(token("card", 1)).toBe(DARK_SURFACE);
  });

  /**
   * And the other two surfaces, which the boundary tests above also check
   * against by literal. If the palette moves and these stop matching, those
   * checks are measuring a colour the app no longer draws on.
   */
  it("the light card and the dark page are still what the boundary tests assume", () => {
    expect(token("card", 0)).toBe("#ffffff");
    expect(token("background", 1)).toBe("#0f0f12");
  });

  /** The ordering the clamp's choice of surface rests on. */
  it("the light card is the easier light surface, the dark page the easier dark one", () => {
    expect(relativeLuminance(token("card", 0))).toBeGreaterThanOrEqual(
      relativeLuminance(token("background", 0)),
    );
    expect(relativeLuminance(token("card", 1))).toBeGreaterThanOrEqual(
      relativeLuminance(token("background", 1)),
    );
  });

  /**
   * The palette's own accent is the fallback `--accent-safe` resolves to when
   * no event has a colour, so it has to clear the same bar unaided — otherwise
   * every event without a theme has an under-contrast focus ring and only the
   * themed ones are safe, which would be an absurd place to end up.
   */
  it("the palette's own accent clears 3:1 against its own card, in both schemes", () => {
    const accents = [
      ...css.matchAll(
        /--primary:\s*oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)/g,
      ),
    ].map((m) => oklchToHex(Number(m[1]), Number(m[2]), Number(m[3])));

    expect(accents).toHaveLength(2);
    expect(contrastRatio(accents[0], LIGHT_SURFACE)).toBeGreaterThanOrEqual(
      AA_NON_TEXT_CONTRAST,
    );
    expect(contrastRatio(accents[1], DARK_SURFACE)).toBeGreaterThanOrEqual(
      AA_NON_TEXT_CONTRAST,
    );
  });

  /**
   * Every text-on-surface pair in the palette, in both schemes.
   *
   * These are palette entries rather than derived values, so nothing in
   * `event-theme` is watching them and axe cannot see them either — the pages
   * are audited as markup with no stylesheet. Without this they are unchecked,
   * which matters most for the four RSVP badges: `success`, `warning` and
   * `destructive` exist only to colour an answer, they are `text-xs`, and they
   * are on both pages in scope.
   */
  const SCHEMES = ["light", "dark"] as const;

  /** The value of a token in one of the two `:root` blocks, as `#rrggbb`. */
  function token(name: string, scheme: 0 | 1): string {
    const all = [
      ...css.matchAll(
        new RegExp(`--${name}:\\s*(oklch\\([^)]*\\)|var\\(--[a-z-]+\\))`, "g"),
      ),
    ].map((m) => m[1]);

    expect(all.length, `globals.css declares --${name} twice`).toBe(2);
    const value = all[scheme];

    const reference = /^var\(--([a-z-]+)\)$/.exec(value);
    if (reference) return token(reference[1], scheme);

    const [, l, c, h] = /oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)/.exec(
      value,
    )!;
    return oklchToHex(Number(l), Number(c), Number(h));
  }

  const PAIRS: [surface: string, text: string][] = [
    ["background", "foreground"],
    ["card", "card-foreground"],
    ["popover", "popover-foreground"],
    ["primary", "primary-foreground"],
    ["secondary", "secondary-foreground"],
    ["accent", "accent-foreground"],
    ["destructive", "destructive-foreground"],
    ["success", "success-foreground"],
    ["warning", "warning-foreground"],
  ];

  for (const [index, scheme] of SCHEMES.entries()) {
    it.each(PAIRS)(
      `%s carries legible %s in ${scheme} mode`,
      (surface, text) => {
        const ratio = contrastRatio(
          token(text, index as 0 | 1),
          token(surface, index as 0 | 1),
        );
        expect(
          ratio,
          `--${text} on --${surface} (${scheme}) is ${ratio.toFixed(2)}:1`,
        ).toBeGreaterThanOrEqual(AA_TEXT_CONTRAST);
      },
    );

    /**
     * `muted` and `muted-foreground` are explicitly *not* a pair — the comment
     * in `globals.css` says muted-foreground is sized to read on
     * `--background`. So that is what it is checked against. It is the
     * secondary text under every field label on the invitation page, including
     * the one carrying "including yourself".
     */
    it(`muted-foreground reads on the page background in ${scheme} mode`, () => {
      const i = index as 0 | 1;
      const ratio = contrastRatio(token("muted-foreground", i), token("background", i));
      expect(ratio, `${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
        AA_TEXT_CONTRAST,
      );
    });

    /** And on the card, which is where most of it actually sits. */
    it(`muted-foreground reads on a card in ${scheme} mode`, () => {
      const i = index as 0 | 1;
      const ratio = contrastRatio(token("muted-foreground", i), token("card", i));
      expect(ratio, `${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
        AA_TEXT_CONTRAST,
      );
    });

    /**
     * The outline of a text field is the only thing saying a field is there,
     * which is "visual information required to identify a user interface
     * component" and so 3:1 under SC 1.4.11 — not 4.5:1, and not exempt.
     *
     * `--border` is deliberately not checked: a card edge or a divider is
     * decoration, nothing is identified by it, and the criterion does not
     * reach it. The two tokens held the same faint value until KAN-22, which
     * is why fields were at 1.39:1 against the card.
     */
    it(`the outline of a text field is visible on a card in ${scheme} mode`, () => {
      const i = index as 0 | 1;
      const ratio = contrastRatio(token("input", i), token("card", i));
      expect(ratio, `--input: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
        AA_NON_TEXT_CONTRAST,
      );
    });

    it(`the outline of a text field is visible on the page background in ${scheme} mode`, () => {
      const i = index as 0 | 1;
      const ratio = contrastRatio(token("input", i), token("background", i));
      expect(ratio, `--input: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
        AA_NON_TEXT_CONTRAST,
      );
    });
  }
});
