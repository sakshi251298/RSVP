"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";

/**
 * One-click copy of a link.
 *
 * The link itself is rendered as text as well as copied, because the copy
 * button is the convenience and the visible link is the fallback: clipboard
 * access is refused outright in some browsers and in any insecure context, and
 * a host who cannot copy must still be able to read the link and send it.
 *
 * The path is relative; the origin is added in the browser, which is the only
 * place that knows what it is.
 */
export function CopyLink({
  path,
  label,
  /**
   * What the link is for, and for whom.
   *
   * The guest list is two of these per household, so without it the page is a
   * column of buttons all called "Copy". A sighted host reads the row the
   * button sits in; a screen-reader user pulling up the page's list of buttons
   * gets forty identical entries and no way to tell the Patels' view link from
   * their response link — which is precisely the mix-up this screen is built to
   * prevent. SC 2.4.6.
   */
  forWhom,
}: {
  path: string;
  label: string;
  forWhom?: string;
}) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    const absolute = new URL(path, window.location.origin).toString();
    try {
      await navigator.clipboard.writeText(absolute);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard refused — the link is on the page, so there is nothing to
      // recover from and nothing worth interrupting the host about.
      setCopied(false);
    }
  }

  return (
    <span className="mt-1 flex flex-wrap items-center gap-2">
      <code className="rounded-sm bg-muted px-2 py-1 font-mono text-xs break-all text-muted-foreground">
        {path}
      </code>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={copy}
        /*
          The visible words have to be *inside* the accessible name, not
          replaced by it (SC 2.5.3) — otherwise a host using voice control says
          "click Copied" and nothing happens. So the state leads and the
          household is appended, rather than the label being swapped out.
        */
        aria-label={
          forWhom ? `${copied ? "Copied" : label} for ${forWhom}` : undefined
        }
      >
        {copied ? "Copied" : label}
      </Button>
      {/*
        Announced rather than only recoloured, because the only feedback a copy
        gives is that the word changed, and a screen-reader user watching the
        button has no way to notice that.
      */}
      <span role="status" aria-live="polite" className="sr-only">
        {copied
          ? `${label}${forWhom ? ` for ${forWhom}` : ""} copied to the clipboard`
          : ""}
      </span>
    </span>
  );
}
