# WCAG 2.2 AA

KAN-22 covered the public invitation page and the host dashboard. **KAN-38
extended it to `/verify`, `/verify/[token]`, `src/app/host/families/**`,
`src/app/host/events/[id]/invitations/**` and `/admin/accounts`**, and pulled
the audits that had accumulated in three other test files into the one the CI
step actually names.

Still **not** covered, and each for a reason: `/signin` and `/signup` (KAN-17
is adding a forgot-password link to them), and the event create/edit form and
the invitation page's description rendering (KAN-24's). What was found in them
by reading is at the bottom, unfixed.

The invitation page is the one that counts. Guests did not choose this
software, they arrive on a phone from an email, and some of them use a screen
reader or cannot use a mouse. The host pages have one user who chose the
product — but they are also the pages holding **other people's contact
details**: a relative's address and phone number on the household pages, who
was emailed on the invitation screen, and every registered address on
`/admin/accounts`. A page that reads out three unlabelled facts about somebody
else's family, or offers a control list saying "Edit" nine times, fails the
person using it whether or not any rule names the failure.

## What runs automatically

| Check | Where | Gate |
|---|---|---|
| axe-core, WCAG 2.0/2.1/2.2 A+AA rule sets, over **every page of the app in every state it renders in** — see the list below | `tests/unit/a11y-audit.test.ts` | `pnpm test` **and** a named CI step, `pnpm test:a11y` |
| Heading outline, landmarks, one `main`, no content outside a landmark | same, as named rules — axe files these under "best practice", so running only the WCAG tags would have left the ticket's own heading criterion unchecked | same |
| The specific fixes below, one assertion each — the help text attached to the right field, the refusal naming the right field, the flyer's description, the two real fieldsets, each copy button's own name; and from KAN-38, every per-member and per-household and per-account control carrying a name of its own, with no two names repeated on a page | same | same |
| Contrast of a host-chosen accent, against hostile colours and then against the whole sRGB cube, on both surfaces in both colour schemes | `tests/unit/theme-contrast.test.ts` | same |
| Every text-on-surface pair in the palette, in both schemes — including the four RSVP badges, which nothing else checks — and the outline of a text field | same | same |
| The palette values the guarantee is computed from, read back out of `globals.css`, still matching the constants in `lib/event-theme` | same | same |
| The audit catching planted faults — a missing label, a missing `alt`, a nameless link, a skipped heading level, loose content, a bogus role, **a page with no `h1`, a page with no `main`** | `tests/unit/a11y-audit.test.ts`, last block | same |

### The pages and states audited

49 rendered states, every one a separate document, because a page that is clean
while empty and broken once a refusal appears is a broken page:

| Page | States |
|---|---|
| `/invite/[token]` | response link, view-only link, general link, no party-size maximum, with a flyer, a refusal, the saved confirmation, cancelled, deadline passed, not found |
| `/host/events/[id]/dashboard` | populated, nobody answered, nobody invited, filter matching nothing, not-yours, error boundary, loading |
| the host navigation | signed in, unverified banner, signed out |
| `/verify` | waiting, link sent, rate-limited, nothing-to-send, already confirmed |
| `/verify/[token]` | confirmed, already used, expired, opens nothing |
| `/host/families` | empty, populated, three refusals, deleted |
| `/host/families/[id]` | populated, no members, editing a member, confirming delete, five refusals, five outcome notes, not-yours, malformed id |
| `/host/events/[id]/invitations` | nobody invited, populated with a delivery gap, **no general link**, confirming a revoke, revoked, just sent, four refusals |
| `/admin/accounts` | as ADMIN, as MANAGER, the refusal a USER gets, four refusals, role changed |

They used to be spread across four test files, of which the CI step named one.
KAN-38 moved them into that one. A page can be audited and the audit still not
be part of the check — three of them were.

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
- **Target sizes (SC 2.5.8).** axe has a `target-size` rule and it needs
  layout, so it cannot run here either. The one place it bites is noted on the
  checklist below.
- **`/signin`, `/signup`, the event create/edit form, and the invitation page's
  description rendering.** Being edited by other tickets; findings at the
  bottom.

### What the audit was not seeing at all until KAN-38

Worth its own heading, because it is the exact failure mode this document was
written to prevent and it happened anyway, inside the thing that was supposed
to prevent it.

`page-has-heading-one` and `landmark-one-main` were named in the rule list,
were run on every page, and **could never report anything**. axe decides "does
this page have an `h1`" only after deciding whether a modal is covering the
page, and that modal check calls `document.elementsFromPoint`. jsdom does not
implement it. The call threw, axe caught the error, wrote `error-occurred` on
the node, and moved on — no violation, no incomplete, no warning. So for the
whole life of KAN-22's audit, a page with no `h1` and a page with three `main`
landmarks were both reported clean, and KAN-22's loading-skeleton `skip` was
skipping a rule that had never run.

It surfaced because KAN-38 audited a page that genuinely has no `h1` — the
household-not-found state, whose only heading was a `CardTitle`, which renders
an `h3` — and watched it pass. `tests/helpers/axe.ts` now stubs both hit-test
methods (there is no modal in a static document, so an empty stack is the
right answer), and the planted-fault block asserts both rules by name so the
audit cannot regress to silence again.

The lesson, written down because it generalises: **a rule that runs is not a
criterion that is checked.** The only way to know which you have is to break
the page on purpose and watch the audit fail.

## Checks done by reading

Not by using. Every `[x]` below was established by reading the rendered markup
and the components — which settles whether the markup is shaped correctly and
settles nothing about whether it works for somebody. What needs a person, a
screen reader or a browser is in the next section, and it is all still open.

### KAN-22, over the invitation page and the dashboard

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
### Added by KAN-38, by the same means — reading markup and components

- [x] **Keyboard-only path through the new pages.** Still no positive
      `tabindex` anywhere in the app: `grep -rn tabIndex src/` returns only
      `-1`, on the invitation page's two notes, on `/verify`'s three, and in
      the `TAKES_FOCUS` constant the household pages' `Notice` and `Problem`
      now share. Every `onClick` in the app is on a native `<Button>` — there
      is no element made clickable without being focusable, no custom widget
      and no focus trap, so tab order is document order on all of these pages.
- [x] **Every field has a real label, on every one of these pages.** The
      households' `Field` and the role select's `SelectField` both emit a
      native `label[for]` against a unique id. The invitation screen's
      household checkboxes are wrapped in their `label`. The repeated-name
      problem was the real finding here, below.
- [x] **No repeated control names.** This is the one that mattered and it was
      broken everywhere. A household of nine members rendered eighteen
      controls named "Edit" and "Remove"; the invitation screen rendered one
      "Re-send invitation" per household; `/admin/accounts` rendered a select
      labelled "Role" and a button saying "Change role" per registered
      address. Each now names its subject — `Edit Ravi`, `Remove Ravi from
      this household`, `Re-send invitation to The Patels`, `Change role for
      member@example.test` — with the visible words kept *inside* the
      accessible name so voice control still matches (SC 2.5.3). The audit
      asserts, on a populated household, that no two `aria-label`s on the page
      are the same.
- [x] **Other people's details say what they are.** A member's row was three
      unlabelled greys — address, number, relationship — read aloud as a run
      of facts with no indication which was which, a phone number worst of
      all. It is a `dl` with `sr-only` `dt`s now. The invitation screen's
      recipient list says "emailed at" before the address.
- [x] **Every refusal and every outcome is announced, not only coloured.**
      `Problem` takes focus by default and `Notice` takes it when it reports
      what a submission just did, which is KAN-22's `Note` copied as its notes
      suggested. A standing fact — "this event is cancelled", "you may read
      this list but not change it" — deliberately does not, and the audit
      asserts that distinction both ways.
- [x] **Heading outline.** Three pages skipped from `h1` straight to an `h3`,
      because `CardTitle` renders an `h3` and each page's first section was a
      card. The invitation screen's outline depended on whether the event
      happened to have a general link. Fixed, and now actually checked — see
      the note above about why it was not.

## What a human still has to do

Five items were open after KAN-22. Three are still open, one gained pages, and
KAN-38 adds two. **Nothing on this list has been done.** There is no screen
reader and no browser in the environment any of this was implemented in, and
"the markup is shaped correctly" is not the same claim as "it works".

- [ ] **A real screen reader — NVDA, VoiceOver, TalkBack.** NOT DONE, by
      KAN-22 or by KAN-38. What a human needs to confirm:
      1. On the invitation page, submit with no answer chosen. The refusal
         should be *spoken* on arrival. It is a `role="alert"` present in the
         markup on load rather than inserted into a live document, which
         several screen readers say nothing about — hence the `autofocus`,
         which is the belt to that braces. **Still the single most likely
         thing on this list to be wrong**, and it now applies to far more
         pages: the same pattern is on `/verify`, both household pages, the
         invitation screen and `/admin/accounts`. If it turns out not to be
         spoken, it is not six fixes — it is one, in
         `host/families/fields.tsx` and the invitation page's `Note`.
      2. The same for every confirmation: an answer saved, a link re-sent, a
         member added, invitations sent, a role changed.
      3. Move to the party-size field after a refusal about it and confirm the
         refusal is read as its description.
      4. Pull up the control list on a household with several members and on a
         guest list with several households, and confirm each Edit, Remove,
         Re-send and Copy names its subject. The markup is asserted; whether
         the screen reader reads `aria-label` over the visible text on a
         `Button asChild` wrapping a `Link` is not.
      5. Copy a link and confirm the live region says so.
      6. Read one member's row and confirm the `sr-only` `dt`s are announced
         as the labels of their values rather than run together with them.
- [ ] **Zoom to 200% and a 320px viewport.** NOT VERIFIED, on any page.
      What was done instead, because it can be done without a browser: a
      static sweep of every page in scope for anything that cannot reflow.
      Nothing in them sets a fixed width, a `min-width`, or a column count;
      the containers are `max-w-*`, which is a maximum and not a width; every
      row that puts controls beside content carries `flex-wrap`, and the
      multi-column rows are `sm:flex-row`, so below 640px they are already one
      column; the one long unbreakable string on any of these pages — the
      base64 invite token in the copy block — carries `break-all`.
      That is necessary and nowhere near sufficient. Two specific things to
      measure rather than assume:
      - `Button` is `whitespace-nowrap`. The longest labels are "Yes, delete
        this household", "Yes, revoke it", "Keep the invitation" and "Re-send
        invitation", and the first of those sits inside a card's `px-6` inside
        a page's `px-4`, leaving roughly 240px at a 320px viewport. It is
        close. It may already overflow.
      - the flyer on the invitation page, which is the only image in the app.
- [ ] **Target size (SC 2.5.8, which is new at AA in 2.2).** NOT VERIFIED and
      not caught by anything automated — axe's `target-size` rule needs
      layout. The invitation screen's household checkboxes are `size-4`, 16px,
      below the 24px minimum. They are wrapped in their `label`, so the target
      is the whole row, and consecutive rows are `gap-2` apart — which on
      paper satisfies 2.5.8's spacing exception (24px circles centred on each
      target not overlapping) by a few pixels. "On paper" is doing a lot of
      work in that sentence. Measure it.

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

### Still open, found by KAN-38

- **`src/app/host/events/fields.tsx` — the focus ring is diluted again.** Its
  shared `CONTROL` string ends `focus-visible:ring-ring/40`. That is the exact
  fault KAN-22 found and fixed, by two characters each, in
  `components/ui/input.tsx` and `components/ui/select.tsx`: `--ring` is
  `--accent-safe`, which is clamped to at least 3:1 against the surface behind
  it, and at 40% alpha it lands somewhere near 1.5:1 — under SC 1.4.11, on the
  one thing telling a keyboard user where they are. **It is one line.** Not
  fixed here because KAN-24 is in this file this wave, and a conflict in the
  event form was not worth it; the `/admin/accounts` role select is the only
  control in KAN-38's scope that wears it, and every field on the event
  create/edit form wears it too. Whoever has that file next should delete
  `/40`.
- **`/signin` and `/signup`.** Not inspected in detail, again — KAN-17 owns
  them this wave and is adding a forgot-password link. KAN-22 asked for the
  same error-announcement pass and that is now a one-line change rather than a
  pattern to copy: import `Problem` from `host/families/fields`, which takes
  focus by default, or lift it somewhere more neutral than a folder called
  `families` if that grates. The same note applies to whatever page the
  password-reset flow adds.
- **The event create/edit form, and the invitation page's description
  rendering.** KAN-24's, untouched and unaudited. The form is the obvious next
  page for this treatment: it is eight fields with per-field `FieldError`s,
  which is a better shape than a banner, but `FieldError` renders a bare
  `role="alert"` with no `aria-describedby` tying it to its field and no
  `aria-invalid` on the field — so the refusal is announced and the field it is
  about is not marked. `fieldAria` in `invite/[token]/rsvp-form.tsx` is the
  helper that does both.

### From KAN-22, now resolved

- `src/app/host/families/**` — audited and fixed by KAN-38. KAN-22 guessed the
  member-row editors were "the likeliest place for an unlabelled input". They
  were not: every input had a real label. The fault was that nine of them had
  the *same* label, which no rule catches.
- `src/app/host/events/**` other than the dashboard — the invitation screen is
  audited and fixed by KAN-38. The create/edit form is above, still open.
- `src/components/ui/badge.tsx` — the RSVP traffic light. Measured rather than
  guessed at: all four variants clear 4.5:1 in both schemes, and they are now
  in the contrast test so they stay that way. Nothing to fix.
- `src/components/ui/input.tsx` and `ui/select.tsx` — **were** changed by
  KAN-22, by two characters each: their focus ring was `ring-ring/40`, the
  accent diluted to roughly a third of its contrast, which put the one thing
  telling a keyboard user where they are under 3:1. Still correct. The copy of
  that bug in `host/events/fields.tsx` is above.
