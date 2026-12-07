import { renderableDescription } from "@/domain/rich-text";
import { RICH_TEXT_CLASS } from "@/components/rich-text-style";
import { cn } from "@/lib/utils";

/**
 * The host's description, rendered.
 *
 * A server component with no state and no hooks, deliberately: the guest's
 * invitation page is read on a phone with one bar and must be legible before
 * any bundle arrives. The editor on the host's form is a client component
 * because a WYSIWYG cannot be anything else — but nothing on the guest's side
 * of this feature is.
 *
 * It is the *only* place `dangerouslySetInnerHTML` is used for a host's words,
 * and the string it hands over has been through the allow-list on this
 * request. See `domain/rich-text` for why that second pass is not redundant.
 */

/**
 * Renders a description out of the `events.description` column, whichever of
 * the two forms it is in.
 *
 * `null` when there is nothing to show, so a caller can decide whether to draw
 * the rule above it — an empty bordered box where a description is not is
 * worse than no box.
 */
export function EventDescription({
  stored,
  className,
}: {
  stored: string | null | undefined;
  className?: string;
}) {
  const description = renderableDescription(stored);
  if (description === null) return null;

  /**
   * Plain text — every row written before KAN-24 — goes in as a JSX value,
   * which React escapes. `whitespace-pre-wrap` keeps the host's own line
   * breaks, which is the only formatting the plain box ever had.
   */
  if (description.kind === "plain") {
    return (
      <div className={cn("whitespace-pre-wrap", className)}>
        {description.text}
      </div>
    );
  }

  return (
    <div
      className={cn(RICH_TEXT_CLASS, className)}
      dangerouslySetInnerHTML={{ __html: description.html }}
    />
  );
}
