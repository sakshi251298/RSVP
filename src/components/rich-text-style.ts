import { cn } from "@/lib/utils";

/**
 * How rich text looks, as one string shared by the guest's page and the host's
 * editor — so what the host types is what the guest reads.
 *
 * Arbitrary *selectors*, because the elements come out of a sanitiser rather
 * than out of JSX and cannot carry classes of their own. No arbitrary values
 * and no colour: every size is a step off the type scale and every colour is a
 * semantic token, as `globals.css` requires.
 */
export const RICH_TEXT_CLASS = cn(
  "[&>*:first-child]:mt-0",
  "[&_p]:mt-3",
  "[&_h2]:mt-5 [&_h2]:text-base [&_h2]:font-semibold [&_h2]:text-foreground",
  "[&_ul]:mt-3 [&_ul]:list-disc [&_ul]:pl-5",
  "[&_ol]:mt-3 [&_ol]:list-decimal [&_ol]:pl-5",
  "[&_li]:mt-1",
  "[&_strong]:font-semibold [&_strong]:text-foreground",
  "[&_a]:font-medium [&_a]:text-foreground [&_a]:underline [&_a]:underline-offset-2",
  // A link is a 44px touch target on the invitation page's own rule; an inline
  // one inside a paragraph cannot be, so it gets the thing that actually helps
  // on a phone — a visible underline, above — plus a focus ring that is not
  // the browser's hairline.
  "[&_a:focus-visible]:outline-2 [&_a:focus-visible]:outline-offset-2 [&_a:focus-visible]:outline-ring",
);
