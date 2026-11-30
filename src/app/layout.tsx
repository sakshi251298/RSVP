import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import "./globals.css";

export const metadata: Metadata = {
  title: "RSVP",
  description: "Family-aware event invitations",
};

/**
 * `colorScheme: "light dark"` tells the browser to paint its own chrome —
 * form controls, scrollbars, the overscroll area — to match the user's
 * preference. `globals.css` handles the app's colours through
 * `prefers-color-scheme`; this handles the parts of the page the app does not
 * paint. Without it a dark page gets white scrollbars.
 *
 * There is no theme toggle and no `.dark` class. Dark mode here is the OS
 * preference and nothing else: that is the acceptance criterion, and it also
 * means no flash of the wrong theme on first paint, because no JavaScript is
 * involved in the decision. A later ticket wanting a manual override adds a
 * `.dark` selector beside the media query in `globals.css` — the semantic
 * tokens do not change.
 */
export const viewport: Viewport = {
  colorScheme: "light dark",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
