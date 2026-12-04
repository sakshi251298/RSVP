# WCAG 2.2 AA — the invitation page and the host dashboard

KAN-22. Scope: `src/app/invite/**` and
`src/app/host/events/[id]/dashboard/**`. The sign-in pages, the family pages
and the rest of `host/events/**` were being edited by KAN-16 and KAN-23 while
this was done and are **not** covered — what was found in them is at the
bottom.

The invitation page is the one that counts. Guests did not choose this
software, they arrive on a phone from an email, and some of them use a screen
reader or cannot use a mouse. The dashboard has one user who chose the product.

## What runs automatically

| Check | Where | Gate |
|---|---|---|
| axe-core, WCAG 2.0/2.1/2.2 A+AA rule sets, over 17 rendered page states — both links and the general link, with and without a flyer, bounded and unbounded party size, a refusal, a confirmation, cancelled, past deadline, not found; the dashboard populated, unanswered, uninvited, filtered to nothing, not-yours, loading and errored | `tests/unit/a11y-audit.test.ts` | `pnpm test` **and** a named CI step, `pnpm test:a11y` |
| Heading outline, landmarks, one `main`, no content outside a landmark | same, as named rules — axe files these under "best practice", so running only the WCAG tags would have left the ticket's own heading criterion unchecked | same |
| The specific fixes below, one assertion each — the help text attached to the right field, the refusal naming the right field, the flyer's description, the two real fieldsets, each copy button's own name | same | same |
| Contrast of a host-chosen accent, against hostile colours and then against the whole sRGB cube, on both surfaces in both colour schemes | `tests/unit/theme-contrast.test.ts` | same |
| Every text-on-surface pair in the palette, in both schemes — including the four RSVP badges, which nothing else checks — and the outline of a text field | same | same |
| The palette values the guarantee is computed from, read back out of `globals.css`, still matching the constants in `lib/event-theme` | same | same |
| The audit catching planted faults — a missing label, a missing `alt`, a nameless link, a skipped heading level, loose content, a bogus role | `tests/unit/a11y-audit.test.ts`, last block | same |

CI runs it twice on purpose: once inside the suite, once as its own step so a
failure says "accessibility" rather than being one red line in a five-hundred
test run. Neither is advisory. `continue-on-error` is absent.

### What the automated audit cannot see

Said plainly, because an audit whose limits are not written down gets read as
covering everything:

- **Contrast, in axe.** The pages are rendered to markup with no stylesheet
  attached, so there are no computed colours for axe to measure. Its
  `color-contrast` rule is switched off rather than left reporting "incomplete"
  forever, and contrast is checked arithmetically instead, from the token
  values. That is stronger for the accent (every colour in sRGB, not the one
  that happened to be on screen) and weaker for everything else: a Tailwind
  class naming the wrong token would not be caught by either.
- **Focus order and focus visibility.** Both need layout and a real `:focus`.
- **What a screen reader actually says.** axe checks that a name exists, not
  that it is the right name, and it cannot hear a live region fire.
- **Reflow, zoom, and anything about how it looks at 320px or 200%.**
- **Pages outside the two in scope.**

## Manual checks

Done by reading the rendered markup and the components, on this branch, by the
implementer:

- [x] **Keyboard-only path through the invitation page.** Tab order follows the
      document: the refusal or confirmation note (which takes focus on load),
      the three answer rows, household name, party size, each attendee row, the
      message, the submit button. No positive `tabindex` anywhere in the app
      (`grep` for `tabIndex` returns the two `-1`s on those notes). No custom
      widget, no focus trap, no element made clickable without being
      focusable — every control is a native `input`, `select`, `textarea`,
      `button` or `a[href]`.
- [x] **Visible focus.** Buttons and fields carry `focus-visible:ring-2
      ring-ring`. The answer rows did not: the dial inside them gets the
      browser's own ring, drawn around a 20px control inside a 44px target,
      which is easy to miss. `.choice:focus-within` now outlines the whole row
      in `--accent-safe`. That token is where the real work went — see below.
- [x] **Every field has a real label.** `label[for]` on the three named
      fields, `legend` on the two genuine groups, `aria-label` on each
      positional attendee row and on both dashboard filter controls. Three
      single-field `fieldset`s were removed: a `fieldset` with no `legend` is
      an unnamed group, and a screen reader read them as "group, group, group".
- [x] **Help text is associated, not merely adjacent.** `aria-describedby` on
      every field that has it. "Including yourself" is the sentence the whole
      party-size rule rests on and a guest who heard only the label was not
      told it.
- [x] **Heading outline and landmarks.** Asserted automatically, as above.
- [x] **Alt text.** One image in scope, the host's flyer. It is described as
      the host's flyer for the event rather than as a filename, and not as the
      bare event title, which the `h1` two lines below already says.
- [ ] **A real screen reader — NVDA, VoiceOver, TalkBack.** NOT DONE. There is
      no screen reader in the environment this was implemented in and no honest
      way to claim it. What a human needs to confirm, in one pass each over the
      invitation page and the dashboard:
      1. Submit the form with no answer chosen. The refusal should be *spoken*
         on arrival. It is a `role="alert"` that is present in the markup on
         load rather than inserted into a live document, which several screen
         readers say nothing about — hence the `autofocus` on it, which is the
         belt to that braces. This is the single most likely thing on the list
         to be wrong.
      2. The same for the confirmation after a successful answer.
      3. Move to the party-size field after a refusal about it and confirm the
         refusal is read as its description.
      4. Pull up the list of buttons on a dashboard with several households and
         confirm each "Copy link" names its household.
      5. Copy a link and confirm the live region says so.
- [ ] **Zoom to 200% and a 320px viewport.** Not verified. Nothing in either
      page is fixed-width and the measure is `max-w-xl`, but "should reflow"
      is not "does reflow".

## The accent-colour guarantee, and the three things wrong with it

`lib/event-theme` promised that a host cannot make their own invitation
unreadable — the worst they can do is an ugly button. KAN-23 has since landed
the host-facing colour field, so the promise is load-bearing now rather than
hypothetical. Tested against colours picked to break it, it was wrong twice —
and the fix for the second was then wrong once more, in a way only the test
caught.

1. **Text on the accent was under AA for a band of mid-tones.** The derivation
   picked whichever of white or `#111111` contrasted better, on the argument
   that the two sit at opposite ends of the luminance range. `#111111` is not
   an endpoint — its own luminance is 0.0055 — and sweeping the cube finds
   saturated magentas around `#d010e0` where the better of the two is
   **4.35:1**. Under 4.5:1, on a button, with nothing to announce it. Fixed by
   escalating to true black for exactly those colours; the worst case in sRGB
   is now 4.58:1 and the softer near-black is still the default everywhere
   else.

2. **The accent was also being used as a boundary, where a pale colour is not
   ugly but invisible.** `--ring` was the host's raw colour. A pale yellow gave
   a focus ring at **1.08:1** against the white card and pure white gave
   **1.00:1** — a keyboard user with no way to tell where they are, on the one
   page a guest ever sees. The same applied to the border and the dial of the
   chosen answer, which is how a guest sees *which answer is selected*. SC
   1.4.11 and SC 2.4.7.

   Fixed by splitting the accent in two. `--primary` is still the host's colour
   exactly as typed, because it is a **fill** and the text on it is derived.
   `--accent-safe` is the same colour pushed to at least 3:1 against the
   surface behind it, and is what every **boundary** uses. It keeps the hue — a
   host's pale yellow comes back as a darker yellow, still their colour and
   still their mistake to look at, but visible. It is emitted once per colour
   scheme, because the surfaces are near-white in one and near-black in the
   other, and resolved in `globals.css`; with no event theme it falls back to
   the palette's own accent, which already clears both targets.

   The surface to clamp against is not the same one in both schemes, which was
   the third thing wrong and was caught by the test rather than by thinking. In
   light mode the clamp darkens, so the hardest surface is the *darkest* light
   one — `--background`, not the white card; clamping against the card gave
   3.36:1 on the card and 2.94:1 on the page three pixels away. In dark mode
   the clamp lightens, so it is the *lightest* dark one, `--card`. Both
   surfaces are now asserted in both schemes rather than only the one the
   clamp targeted, so the reasoning is checked and not trusted.

Hostile-colour result, after the fix: pure white, ivory, pale yellow, mid grey,
the 4.5:1 grey, pure black, near-black, saturated yellow, green, blue and
magenta all clear 4.5:1 for text on the accent and 3:1 for the accent as a
boundary, in both colour schemes — and so does every colour in sRGB on a sweep
of the cube.

## Found outside scope — not fixed, reported

Audited by reading, not changed, because KAN-16 and KAN-23 were in these files:

- `src/app/signin/page.tsx` and `src/app/signup/page.tsx` — KAN-16's. Worth the
  same pass: check the error is announced on arrival rather than only
  recoloured, and that it is associated with the field it is about. The
  invitation page's `Note` with `role="alert"` plus `autofocus`, and the
  `fieldAria` helper in `invite/[token]/rsvp-form.tsx`, are both small enough
  to copy.
- `src/app/host/families/**` — not inspected in detail. The member-row editors
  are the likeliest place for an unlabelled input.
- `src/app/host/events/**` other than the dashboard — KAN-23's, and merged in
  after this work. Its accent-colour field is a labelled hex text box with a
  hint, which is the right shape, and it correctly does not try to warn the
  host about contrast — `useEventTheme` guarantees the outcome whatever they
  type, which is the whole reason the guarantee had to be real rather than
  claimed. The event form itself was not audited; it is the obvious next page
  for this treatment now that a host can reach it.
- `src/components/ui/badge.tsx` — the RSVP traffic light. Measured rather than
  guessed at: all four variants clear 4.5:1 in both schemes, and they are now
  in the contrast test so they stay that way. Nothing to fix.
- `src/components/ui/input.tsx` and `ui/select.tsx` — **were** changed, by two
  characters each: their focus ring was `ring-ring/40`, the accent diluted to
  roughly a third of its contrast, which put the one thing telling a keyboard
  user where they are under 3:1. These are shared components rather than
  dashboard-local, but the dashboard's own search box is one of them and a ring
  visible on one control and not its neighbour is worse than either.
