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
 *   - a **response link** is one person's credential. Everybody in the
 *     household has one; the main member's answers for all of them.
 *
 * Because the URLs are indistinguishable by eye, nothing here relies on the
 * host recognising one. Each gets its own heading, its own explicit statement
 * of who it is for, and a copy button whose accessible name says which link,
 * whose, and which household — so a host copying in a hurry, or by voice, or
 * through a screen reader, cannot pick up the wrong one believing it is
 * another.
 *
 * Every response link wears a warning tone and names the person it belongs to.
 * A host who sends one person's link to all six relatives has handed six people
 * the power to answer in that person's name, and they will not find that out
 * until the answers start changing.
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

/**
 * One member's own response credential.
 *
 * There is one of these per person now, not one per household. The main
 * member's answers for everybody in it; everybody else's answers for
 * themselves. Both are credentials, so both wear the warning tone — what
 * differs is how much a forward costs, not whether it costs anything.
 */
export function ResponseLink({
  token,
  household,
  person,
  scope,
  sentTo,
}: {
  token: string;
  household: string;
  person: string;
  scope: "HOUSEHOLD" | "SELF";
  sentTo: string | null;
}) {
  const answersFor =
    scope === "HOUSEHOLD"
      ? `It answers for everyone in this household.`
      : `It answers for ${person} and nobody else.`;
  return (
    <LinkBlock
      tone="caution"
      heading={`Response link — ${person}`}
      audience={sentTo ? `Emailed to ${sentTo}. ${answersFor}` : answersFor}
      caution={
        scope === "HOUSEHOLD"
          ? "Send it to this person only: anyone who has it can answer for the whole household."
          : "Send it to this person only: anyone who has it can answer in their name."
      }
      path={`/invite/${token}`}
      /*
        The visible words stay short and the accessible name carries whose link
        it is: "Copy response link for Ravi in The Patels". `copyLabel` must be
        a prefix of that name (SC 2.5.3), so the person goes in `forWhom`
        rather than into both — "for Ravi for The Patels" is what putting them
        in both produced, and a screen reader reads it exactly that way.
      */
      copyLabel="Copy response link"
      forWhom={`${person} in ${household}`}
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
