"use client";

import { useState } from "react";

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
    <span className="link-row">
      <code className="link">{path}</code>
      <button type="button" className="copy" onClick={copy}>
        {copied ? "Copied" : label}
      </button>
    </span>
  );
}
