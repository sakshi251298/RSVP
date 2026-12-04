import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { CopyLink } from "./copy-link";

/**
 * The two link kinds, told apart.
 *
 * This is the component the ticket turns on. Both links are a path under
 * `/invite/`, both are a wall of base64, and they do completely different
 * things:
 *
 *   - the **household view link** lets any member of the household read the
 *     invitation. It cannot answer.
 *   - the **response link** is the credential that answers for the household,
 *     and whoever holds it can overwrite whatever anybody else said.
 *
 * Because the two URLs are indistinguishable by eye, nothing here relies on the
 * host recognising one. Each gets its own heading, its own explicit statement
 * of who it is for, and a copy button whose accessible name says which link and
 * which household — so a host copying in a hurry, or by voice, or through a
 * screen reader, cannot pick up the wrong one believing it is the other.
 *
 * The response link additionally wears a warning tone and says what happens if
 * it reaches the wrong person. A host who sends the response link to all six
 * relatives has handed six people the power to overwrite each other, and they
 * will not find that out until the answers start changing.
 *
 * No colour is named here. The tokens come from `globals.css`, which is the
 * only file in the app allowed to hold a literal.
 */

function LinkBlock({
  tone,
  heading,
  audience,
  caution,
  path,
  copyLabel,
  forWhom,
}: {
  tone: "neutral" | "caution";
  heading: string;
  audience: ReactNode;
  caution?: ReactNode;
  path: string;
  copyLabel: string;
  forWhom?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-0.5 rounded-md border px-3 py-2.5",
        tone === "caution"
          ? "border-warning bg-warning/10"
          : "border-border bg-muted/40",
      )}
    >
      <strong className="text-sm font-semibold text-foreground">{heading}</strong>
      <span className="text-xs text-muted-foreground">{audience}</span>
      {caution ? (
        <span className="text-xs font-medium text-foreground">{caution}</span>
      ) : null}
      <CopyLink path={path} label={copyLabel} forWhom={forWhom} />
    </div>
  );
}

/** The household's view link. Every member of the household holds this one. */
export function ViewLink({
  token,
  household,
}: {
  token: string;
  household: string;
}) {
  return (
    <LinkBlock
      tone="neutral"
      heading="Household view link"
      audience="For anyone in this household. It shows the invitation but cannot answer."
      path={`/invite/${token}`}
      copyLabel="Copy view link"
      forWhom={household}
    />
  );
}

/** The owner's response credential. Deliberately not the same token. */
export function ResponseLink({
  token,
  household,
  sentTo,
}: {
  token: string;
  household: string;
  sentTo: string | null;
}) {
  return (
    <LinkBlock
      tone="caution"
      heading="Response link — one person only"
      audience={
        sentTo
          ? `Emailed to ${sentTo}. This is the link that answers for the household.`
          : "This is the link that answers for the household."
      }
      caution="Do not share it with the rest of the household: anyone who has it can change or overwrite the household's answer."
      path={`/invite/${token}`}
      copyLabel="Copy response link"
      forWhom={household}
    />
  );
}

/**
 * The event's general link — the third link on this screen, and a different
 * kind again: it belongs to no household, and a stranger who opens it becomes
 * an ad-hoc household when they answer. Labelled as public so it is not
 * mistaken for either of the per-household links above.
 */
export function GeneralLink({ token }: { token: string }) {
  return (
    <LinkBlock
      tone="neutral"
      heading="General event link — public"
      audience="Safe to post anywhere. It belongs to no household: whoever opens it can answer for themselves. Use it when you cannot list every household in advance."
      path={`/invite/${token}`}
      copyLabel="Copy general link"
    />
  );
}
