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
 */
const CONTROL =
  "flex min-h-11 w-full rounded-md border border-input bg-card px-3 py-2 " +
  "text-base text-foreground shadow-xs transition-colors " +
  "focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 outline-none " +
  "disabled:cursor-not-allowed disabled:opacity-50 " +
  "aria-invalid:border-destructive aria-invalid:ring-destructive/30";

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
 */
export function FieldError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-xs font-medium text-destructive">
      {children}
    </p>
  );
}
