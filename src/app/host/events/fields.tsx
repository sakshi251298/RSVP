import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The form furniture the event screens add to the household ones.
 *
 * A native `<select>` rather than the Radix one in `components/ui/select`:
 * that component is a client component which renders a hidden input and needs
 * JavaScript to put a value in it, and the time zone is the one field on this
 * form that nothing else can be interpreted without. Every other host form in
 * this app submits with scripting off and these do too.
 *
 * No colour is named here. The tokens come from `globals.css`, which is the
 * only file in the app allowed to hold a literal.
 */

/**
 * The same classes `components/ui/input` wears, so a `<select>` and an
 * `<input>` sitting side by side on one form are the same control to look at.
 * Tokens only, and no arbitrary values — see the rules at the top of
 * `src/app/globals.css`.
 *
 * The focus ring is `ring-ring`, at full strength. It was `ring-ring/40`,
 * which is the diluted ring KAN-22 had already taken the alpha off in
 * `ui/input.tsx` and `ui/select.tsx` and which this copy was missed by: at 40%
 * it measures around 1.5:1 against the card, where SC 1.4.11 asks about 3:1 of
 * a non-text indicator. A focus ring a keyboard user can lose track of is the
 * one thing a keyboard-only host cannot work around.
 *
 * Exported since KAN-41, whose address box is a `<textarea>` on a host form
 * and has to look like the controls beside it. A third copy of this list was
 * the alternative, and the `ring-ring/40` paragraph above is what a third copy
 * costs.
 */
export const CONTROL =
  "flex min-h-11 w-full rounded-md border border-input bg-card px-3 py-2 " +
  "text-base text-foreground shadow-xs transition-colors " +
  "focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring outline-none " +
  "disabled:cursor-not-allowed disabled:opacity-50 " +
  "aria-invalid:border-destructive aria-invalid:ring-destructive/30";

/**
 * The id of the element holding one field's refusal.
 *
 * Deterministic from the field name, because the field and the sentence about
 * it are rendered by two different components that never meet — the control
 * needs to point at the words before the words exist.
 */
export function errorId(field: string): string {
  return `${field}-error`;
}

/**
 * What to put on a control so a screen reader says which box is wrong.
 *
 * `FieldError` used to render a bare `role="alert"`. The sentence was
 * announced, but nothing tied it to a control: a host heard that something had
 * been refused without learning which of eight boxes it was, which is SC 3.3.1
 * unmet on a form where "that is too long" could mean four different fields.
 *
 * So the faulty control gets `aria-invalid` — which the `aria-invalid:` classes
 * above were already waiting for, and which is what makes the box look wrong
 * as well as read wrong — and an `aria-describedby` naming the refusal.
 *
 * The hint comes first in that list and the refusal second: what the field is
 * for, then what is wrong with it. Keeping the hint is the point of building
 * the list here rather than passing `aria-describedby` in at the call site,
 * where it would have replaced the hint instead of joining it.
 *
 * `fieldAria` in `invite/[token]/rsvp-form.tsx` does the same job for the
 * guest's form; this is that pattern, for a server-rendered form whose faulty
 * field arrives in the query string.
 */
export function fieldAria(
  /** The field's name, which is also its id on these forms. */
  field: string,
  /** The field the action refused, from `?error=`. */
  on: string | null,
  /** Whether this field renders a hint, whose id must stay in the list. */
  options: { hint?: boolean } = {},
): {
  "aria-describedby"?: string;
  "aria-invalid"?: true;
} {
  const broken = on === field;
  const ids = [
    options.hint === true ? `${field}-hint` : null,
    broken ? errorId(field) : null,
  ].filter((id): id is string => id !== null);

  return {
    ...(ids.length > 0 ? { "aria-describedby": ids.join(" ") } : {}),
    ...(broken ? { "aria-invalid": true as const } : {}),
  };
}

function Shell({
  id,
  label,
  hint,
  hintId,
  className,
  children,
}: {
  id: string;
  label: ReactNode;
  hint?: ReactNode;
  hintId?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label className="text-sm font-medium text-foreground" htmlFor={id}>
        {label}
      </label>
      {children}
      {hint ? (
        <p className="text-xs text-muted-foreground" id={hintId}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/**
 * A labelled `<select>` over a list of values.
 *
 * `placeholder` renders as a first option with an empty value and nothing
 * chosen for the host — which, with `required`, is what makes a choice
 * deliberate rather than whatever happened to be first in the list.
 */
export function SelectField({
  label,
  name,
  hint,
  className,
  options,
  placeholder,
  value,
  id: givenId,
  ...props
}: Omit<React.ComponentProps<"select">, "children" | "value" | "defaultValue"> & {
  label: ReactNode;
  name: string;
  hint?: ReactNode;
  options: readonly string[];
  placeholder?: string;
  /** The current value, for an edit form. Absent means nothing is chosen. */
  value?: string | null;
}) {
  const id = givenId ?? name;
  const hintId = hint ? `${id}-hint` : undefined;

  return (
    <Shell id={id} label={label} hint={hint} hintId={hintId} className={className}>
      <select
        id={id}
        name={name}
        aria-describedby={hintId}
        className={CONTROL}
        defaultValue={value ?? ""}
        {...props}
      >
        {placeholder ? <option value="">{placeholder}</option> : null}
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </Shell>
  );
}

/**
 * The refusal that belongs to one field, rendered beside it.
 *
 * An error on these forms is always about a particular box — a colour that is
 * not hex, a deadline after the start — so the message is shown against that
 * box rather than in a banner at the top where the host has to work out which
 * of eight fields it means.
 *
 * `id` is what makes that true for a host who cannot see where the sentence
 * is sitting: the control points its `aria-describedby` here (see
 * `fieldAria`), so the box and the words about it are one thing rather than
 * two. Rendering this without an `id` is the defect this argument fixes, which
 * is why it is required rather than optional.
 */
export function FieldError({
  id,
  takeFocus = false,
  children,
}: {
  id: string;
  /**
   * Whether the browser should put the caret here on load.
   *
   * Off by default, which is how the event form has always used this: that
   * form renders up to eight of these at once, and the first one grabbing
   * focus would move the host off a page they have not read.
   *
   * On where this is the *only* refusal on the page — KAN-41's address box —
   * because of the thing `Notice` in `host/families/fields` documents at
   * length: a `role="alert"` that was already in the markup when the page
   * loaded is reliably announced by almost nothing. `autofocus` on an element
   * with `tabindex="-1"` is HTML rather than script, so it still works on
   * these forms with scripting off.
   */
  takeFocus?: boolean;
  children: ReactNode;
}) {
  return (
    <p
      id={id}
      role="alert"
      {...(takeFocus ? { tabIndex: -1, autoFocus: true } : {})}
      className="text-xs font-medium text-destructive"
    >
      {children}
    </p>
  );
}
