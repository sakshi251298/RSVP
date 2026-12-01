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

/** A message the host needs to read before anything else on the page. */
export function Notice({
  tone = "info",
  title,
  children,
}: {
  tone?: "info" | "warning" | "danger";
  title?: ReactNode;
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

/** A refusal, which is a different thing from a notice and reads as one. */
export function Problem({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="mt-6 rounded-md border border-destructive bg-destructive/10 px-4 py-3 text-sm text-foreground"
    >
      {children}
    </p>
  );
}
