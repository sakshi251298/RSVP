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
export function CopyLink({ path, label }: { path: string; label: string }) {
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
      <Button type="button" variant="outline" size="sm" onClick={copy}>
        {copied ? "Copied" : label}
      </Button>
      {/*
        Announced rather than only recoloured, because the only feedback a copy
        gives is that the word changed, and a screen-reader user watching the
        button has no way to notice that.
      */}
      <span role="status" aria-live="polite" className="sr-only">
        {copied ? "Link copied to the clipboard" : ""}
      </span>
    </span>
  );
}
