"use client";

import { Toaster as Sonner, toast, type ToasterProps } from "sonner";

/**
 * The toast layer. shadcn/ui's toast *is* Sonner now — its own `<Toast>`
 * component was deprecated in favour of this, which is why there is no
 * `toast.tsx` beside the other seven components.
 *
 * Mount `<Toaster />` once, in a layout, and call `toast("…")` from anywhere
 * in a client component. Nothing mounts it yet; the first ticket that needs a
 * transient confirmation ("link copied", "invitations sent") adds it to the
 * layout that needs it rather than putting it in the root layout, so guest
 * pages do not pay for a toast runtime they never use.
 *
 * `theme="system"` is what honours `prefers-color-scheme` here: Sonner renders
 * in a portal, and the CSS variables below are read from the same tokens as
 * everything else, so it flips with the rest of the app.
 */
function Toaster(props: ToasterProps) {
  return (
    <Sonner
      theme="system"
      className="toaster group"
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--success-bg": "var(--success)",
          "--success-text": "var(--success-foreground)",
          "--error-bg": "var(--destructive)",
          "--error-text": "var(--destructive-foreground)",
          "--border-radius": "var(--radius-md)",
        } as React.CSSProperties
      }
      {...props}
    />
  );
}

export { Toaster, toast };
