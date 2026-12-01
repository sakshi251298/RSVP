/**
 * The three rules the invitation page inlines, and why they are not utilities.
 *
 * Everything else about this page's appearance is Tailwind utilities over the
 * semantic tokens in `globals.css`, which is where every colour in this app
 * lives. These three are here because each is a *guarantee about every control
 * on the page* rather than a decision about one of them, and a guarantee that
 * has to be remembered at each call site is not a guarantee:
 *
 *   1. The 44px touch-target floor. Guests open this from a message on a
 *      phone, one-handed, often outdoors. Stating it once as a rule over every
 *      control means a field added later cannot quietly land under the floor,
 *      which is exactly what happened to shadcn's stock `h-9`.
 *   2. `accent-color`. Radio dials and the native select's own chrome are
 *      painted by the browser, not by us. Pointing them at `--primary` is what
 *      makes the host's colour reach the parts of the form no stylesheet can
 *      otherwise touch — including, for free, the per-event accent, because
 *      `--primary` is the token `useEventTheme` overrides.
 *   3. Reduced motion, as one query over the subtree rather than a
 *      `motion-safe:` prefix on each transition.
 *
 * It names no colour — `var(--primary)` is a reference to the palette, not an
 * entry in it — and it adds no value a token already holds. It is inlined
 * rather than imported because this page's job is to be legible the instant it
 * arrives on a bad connection, and these are the rules that must not wait for
 * a stylesheet.
 */
export const pageStyles = `
  .invite { accent-color: var(--primary); }
  .invite input,
  .invite select,
  .invite textarea,
  .invite button,
  .invite .choice { min-height:44px; }
  @media (prefers-reduced-motion: reduce) {
    .invite *, .invite *::before, .invite *::after {
      transition-duration: 0.01ms !important;
      animation-duration: 0.01ms !important;
    }
  }
`;
