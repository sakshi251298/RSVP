import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * `text-base` rather than shadcn's `text-sm`: anything under 16px makes iOS
 * Safari zoom the viewport on focus, and a guest half-way through an RSVP form
 * on a phone should not have the page jump. `min-h-11` keeps the tap target at
 * 44px. Both are the same reasoning as the hand-written styles they replace.
 */
function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "flex min-h-11 w-full rounded-md border border-input bg-card px-3 py-2 text-base text-foreground shadow-xs transition-colors",
        "placeholder:text-muted-foreground",
        "focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 outline-none",
        "disabled:cursor-not-allowed disabled:opacity-50",
        "aria-invalid:border-destructive aria-invalid:ring-destructive/30",
        "file:inline-flex file:border-0 file:bg-transparent file:text-sm file:font-medium",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
