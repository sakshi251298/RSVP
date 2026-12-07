import type { ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/**
 * The form furniture these two pages share.
 *
 * A native `<label>` and `<input>`, styled with tokens, rather than the Radix
 * `Label` component: every form on these screens has to submit with
 * JavaScript off or still arriving, and a client component in the middle of
 * one buys nothing a `htmlFor` attribute does not already do.
 *
 * No colour is named here. The tokens come from `globals.css`, which is the
 * only file in the app allowed to hold a literal.
 */
export function Field({
  label,
  name,
  hint,
  className,
  ...props
}: React.ComponentProps<typeof Input> & {
  label: ReactNode;
  name: string;
  hint?: ReactNode;
}) {
  // The field name doubles as its id, which is enough while a page holds one
  // such form. A page with several — a household with four members, each with
  // its own edit form — passes an explicit `id` per form, because two inputs
  // sharing an id would point every one of those labels at the first member.
  const id = props.id ?? name;
  const hintId = hint ? `${id}-hint` : undefined;

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label className="text-sm font-medium text-foreground" htmlFor={id}>
        {label}
      </label>
      <Input id={id} name={name} aria-describedby={hintId} {...props} />
      {hint ? (
        <p className="text-xs text-muted-foreground" id={hintId}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Whether the browser should put the caret on an outcome note on load.
 *
 * Every `Notice` and every `Problem` on these screens is the result of a form
 * the host has just submitted: the action redirects, and the note is simply
 * *present* in the markup of the next page rather than inserted into a live
 * one. A `role="alert"` is reliably announced when it appears in a live
 * document; several screen readers say nothing at all about one that was
 * already there when the page loaded. Moving focus to it is what says it — and
 * it puts the host's next Tab at the message rather than back at the top of a
 * page they have already read.
 *
 * `autofocus` on an element with `tabindex="-1"` is HTML and not script, which
 * matters because these forms all work with scripting off.
 *
 * This is KAN-22's `Note` from the invitation page, which that ticket said was
 * small enough to copy. It carries the same caveat it does there: whether it is
 * actually *spoken* is the item on the manual checklist most likely to be
 * wrong, and nobody has run a screen reader against it. `autofocus` is the
 * mitigation, not the proof. See `docs/a11y/wcag-2.2-aa.md`.
 */
const TAKES_FOCUS = { tabIndex: -1, autoFocus: true } as const;

/**
 * A message the host needs to read before anything else on the page.
 *
 * `takeFocus` is opt-in rather than on by default, because not every notice is
 * an outcome: "this event is cancelled" and "you may read this list but not
 * change it" are standing facts about the page, and taking focus for one of
 * those would move the caret off the top of a page the host has not read yet.
 * It is set on the notices that report what a submission just did.
 *
 * Where a page shows a refusal *and* a notice, the refusal wins without either
 * having to know about the other: HTML focuses the first `autofocus` element
 * in document order, and every page here puts its refusals above its notices.
 */
export function Notice({
  tone = "info",
  title,
  takeFocus = false,
  children,
}: {
  tone?: "info" | "warning" | "danger";
  title?: ReactNode;
  takeFocus?: boolean;
  children: ReactNode;
}) {
  const tones = {
    info: "border-border bg-muted text-foreground",
    warning: "border-warning bg-warning/15 text-foreground",
    danger: "border-destructive bg-destructive/10 text-foreground",
  } as const;

  return (
    <div
      role="status"
      {...(takeFocus ? TAKES_FOCUS : {})}
      className={cn(
        "mt-6 flex flex-col gap-1 rounded-md border px-4 py-3 text-sm",
        tones[tone],
      )}
    >
      {title ? <strong className="font-semibold">{title}</strong> : null}
      <span>{children}</span>
    </div>
  );
}

/**
 * A refusal, which is a different thing from a notice and reads as one.
 *
 * It takes focus by default. A refusal is always the outcome of a submission
 * the host is waiting on, there is at most one per page, and a refusal that is
 * not announced is a host pressing the same button again.
 */
export function Problem({
  takeFocus = true,
  children,
}: {
  takeFocus?: boolean;
  children: ReactNode;
}) {
  return (
    <p
      role="alert"
      {...(takeFocus ? TAKES_FOCUS : {})}
      className="mt-6 rounded-md border border-destructive bg-destructive/10 px-4 py-3 text-sm text-foreground"
    >
      {children}
    </p>
  );
}
