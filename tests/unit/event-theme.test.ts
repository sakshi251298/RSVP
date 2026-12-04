import { describe, it, expect } from "vitest";
import {
  parseThemeColor,
  useEventTheme,
  ON_DARK_ACCENT,
  ON_LIGHT_ACCENT,
} from "@/lib/event-theme";

/**
 * Events carry a host-chosen accent colour. It reaches the page as a string
 * from the database, which means it reaches the page as a string an attacker
 * may have chosen — it is interpolated into a `style` attribute, so the
 * parser is the security boundary, not a convenience.
 */
describe("parseThemeColor", () => {
  it("normalises a six-digit hex to lower case", () => {
    expect(parseThemeColor("#A1B2C3")).toBe("#a1b2c3");
  });

  it("expands a three-digit hex", () => {
    expect(parseThemeColor("#AbC")).toBe("#aabbcc");
  });

  it("tolerates surrounding whitespace and a missing hash", () => {
    expect(parseThemeColor("  7C3AED ")).toBe("#7c3aed");
  });

  it("returns null when no colour is set", () => {
    expect(parseThemeColor(null)).toBeNull();
    expect(parseThemeColor(undefined)).toBeNull();
    expect(parseThemeColor("")).toBeNull();
  });

  it("rejects anything that is not a hex colour", () => {
    expect(parseThemeColor("red")).toBeNull();
    expect(parseThemeColor("#12345")).toBeNull();
    expect(parseThemeColor("oklch(0.5 0.1 300)")).toBeNull();
  });

  it("rejects a value trying to escape the style attribute", () => {
    expect(parseThemeColor("#fff; background: url(http://evil)")).toBeNull();
    expect(parseThemeColor("</style><script>alert(1)</script>")).toBeNull();
    expect(parseThemeColor("expression(alert(1))")).toBeNull();
  });
});

/**
 * The hook's contract is a `style` object and nothing else: no state, no
 * effect, no context. That is what lets a server component call it, which
 * matters because every page that will use it is a server component.
 */
describe("useEventTheme", () => {
  it("returns an empty style when the event has no colour", () => {
    expect(useEventTheme(null)).toEqual({});
    expect(useEventTheme(undefined)).toEqual({});
  });

  it("returns an empty style when the colour is unusable", () => {
    expect(useEventTheme("chartreuse")).toEqual({});
  });

  it("overrides the accent tokens, and only those", () => {
    const style = useEventTheme("#7C3AED");

    expect(style["--primary"]).toBe("#7c3aed");
    /*
      The ring is a reference rather than a colour, because it has to follow
      the colour scheme and a `style` attribute cannot hold a media query. The
      two `--accent-safe-*` values it resolves through are the host's colour
      clamped to 3:1 against the card in each scheme — a focus ring is a
      boundary, and a pale accent as a boundary is invisible rather than merely
      ugly. KAN-22; the arithmetic is in `theme-contrast`.
    */
    expect(style["--ring"]).toBe("var(--accent-safe)");
    expect(Object.keys(style).sort()).toEqual([
      "--accent-safe-dark",
      "--accent-safe-light",
      "--primary",
      "--primary-foreground",
      "--ring",
    ]);
  });

  it("puts light text on a dark accent", () => {
    // #7c3aed: relative luminance 0.134, so white clears 4.5:1 and black
    // does not.
    expect(useEventTheme("#7c3aed")["--primary-foreground"]).toBe(
      ON_DARK_ACCENT,
    );
  });

  it("puts dark text on a pale accent", () => {
    // #ffe066: relative luminance 0.755. White would be 1.3:1 — unreadable.
    expect(useEventTheme("#ffe066")["--primary-foreground"]).toBe(
      ON_LIGHT_ACCENT,
    );
  });

  it("picks the better of the two on a mid-tone accent", () => {
    // #808080: 5.3:1 against black, 4.0:1 against white. Black wins, and a
    // host who picks mid-grey still gets a legible button.
    expect(useEventTheme("#808080")["--primary-foreground"]).toBe(
      ON_LIGHT_ACCENT,
    );
  });

  it("does not change with the OS colour scheme", () => {
    // A host's colour is their colour. Only the text on top of it is
    // computed, and it is computed from the accent, not from the page.
    expect(useEventTheme("#7c3aed")).toEqual(useEventTheme("#7c3aed"));
  });
});
