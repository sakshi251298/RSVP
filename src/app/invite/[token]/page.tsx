import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";
import { publicInvitation } from "@/services/public-invitation";
import { responseTokenView } from "@/services/rsvp-response";
import {
  deadlinePassed,
  formatInTimeZone,
  timeZoneAbbreviation,
} from "@/domain/deadline";
import { Badge } from "@/components/ui/badge";
import { RsvpForm } from "./rsvp-form";
import { pageStyles } from "./styles";
import { eventAccent } from "./accent";
import { invitationPresentation } from "./presentation";
import { refusalMessage } from "./messages";

/**
 * The invitation a guest opens from their link. No account, no session, no
 * client-side data fetch: the page is rendered on the server from the token in
 * the URL, so it is readable the moment it arrives on a phone with one bar.
 *
 * It serves both link kinds. A household's invitation link arrives with a
 * household attached and its members pre-filled; the event's general link
 * arrives with neither, and asks the guest who they are instead.
 *
 * The page never shows the host's identity, the rest of the guest list, or any
 * token but the one already in the URL — a link gets forwarded, and whoever it
 * reaches should learn only about the event.
 *
 * On the look of it: every colour, radius, type step and space comes from the
 * tokens in `globals.css`, and nothing here names one. The host's own accent
 * arrives as `--primary` on the outermost element (see `./accent`), which is
 * why the flyer-less header band, the chosen answer and the submit button all
 * follow it with no prop threaded — and why the page is simply the palette's
 * accent, correctly, when no colour is set, which is every event until KAN-23
 * adds the column.
 */

export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export const metadata: Metadata = {
  title: "You're invited",
  /**
   * The token is in this page's own URL. A restrictive referrer policy keeps it
   * out of the `Referer` header on anything the page links or loads, so it is
   * not handed to a third party by the browser.
   */
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

/**
 * `.invite` is the hook the three inlined rules hang off (`./styles`) and the
 * element the accent is scoped to. `max-w-xl` is the measure: an invitation is
 * read, and a line of prose the width of a laptop is not read.
 */
function Shell({
  accent,
  children,
}: {
  accent: Record<string, string>;
  children: React.ReactNode;
}) {
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: pageStyles }} />
      <div className="invite min-h-screen bg-background" style={accent}>
        <main className="mx-auto flex max-w-xl flex-col gap-4 px-4 pt-4 pb-16 sm:gap-6 sm:px-6 sm:pt-10 sm:pb-24">
          {children}
        </main>
      </div>
    </>
  );
}

/** One fact about the event. Label above value, because the values wrap. */
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium tracking-widest text-muted-foreground uppercase">
        {label}
      </dt>
      <dd className="mt-1 font-medium">{children}</dd>
    </div>
  );
}

const TONES = {
  neutral: "border-border bg-muted text-foreground",
  good: "border-success/40 bg-success/10 text-foreground",
  warn: "border-warning/50 bg-warning/15 text-foreground",
  bad: "border-destructive/40 bg-destructive/10 text-foreground",
} as const;

/**
 * Every state that is not the form: closed, cancelled, already answered, the
 * view link, a refusal, a confirmation. One component, so they read as one
 * family of thing to a guest and the tone is the only thing that varies.
 */
function Note({
  tone = "neutral",
  role,
  children,
}: {
  tone?: keyof typeof TONES;
  role?: "alert" | "status";
  children: React.ReactNode;
}) {
  return (
    <p
      role={role}
      className={`rounded-lg border p-4 text-sm sm:text-base ${TONES[tone]}`}
    >
      {children}
    </p>
  );
}

const ANSWER_TONE = {
  YES: "success",
  NO: "destructive",
  MAYBE: "warning",
} as const;

/** A single query-string value, since Next hands them over as string | string[]. */
function oneOf(
  search: Record<string, string | string[] | undefined>,
  key: string,
): string | null {
  const value = search[key];
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

export default async function InvitePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  /**
   * Optional because the form is the only thing that puts anything here: it
   * posts to `./respond`, which redirects back with `sent=1` or a refusal
   * code. That is one submission path, with or without scripting — the form
   * has no second, client-side way in.
   */
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { token } = await params;
  const search = (await searchParams) ?? {};
  /**
   * Three credentials reach this page. Two of them may answer — the event's
   * general link and the household's response link — and the third, the
   * invitation link every member of the household holds, may only read.
   */
  const invitation =
    (await publicInvitation(token)) ?? (await responseTokenView(token));

  /**
   * A link that opens nothing answers 404 — the status, not just the words.
   * Rendering the apology with a 200 told every cache and crawler the page was
   * fine, and told a token-guesser that something was there. The copy lives in
   * `not-found.tsx`, which this hands over to.
   */
  if (!invitation) notFound();

  const { event } = invitation;
  const zone = event.timezone;
  const now = new Date();
  const presentation = await invitationPresentation(token);

  const cancelled = event.status === "CANCELLED";
  const unpublished = event.status !== "PUBLISHED" && !cancelled;
  const closed = deadlinePassed(
    { rsvpDeadline: event.rsvpDeadline, timezone: zone },
    now,
  );
  /**
   * Holding the view link is not holding the credential. A member who opens it
   * reads the event and the answer; the form belongs to whoever holds the
   * response link, and offering it here would only produce a refusal.
   */
  const mayAnswer = invitation.tokenKind !== "INVITATION";
  const open = !cancelled && !unpublished && !closed;

  const saved = oneOf(search, "sent") === "1";
  const refusal = refusalMessage(oneOf(search, "error"), event.maxPartySize);
  /**
   * A guest who answered on the event's general link has just been redirected
   * onto a response link only they hold, and it is in the address bar rather
   * than in an email. Say so once, on the one page where saying it is useful.
   */
  const keepThisLink = saved && invitation.tokenKind === "RESPONSE";

  return (
    <Shell accent={eventAccent(presentation)}>
      <article className="overflow-hidden rounded-lg border border-border bg-card text-card-foreground shadow-sm">
        {presentation.flyerUrl ? (
          /*
           * The host's own artwork, and the first thing a guest sees. Not
           * `next/image`: the URL is object storage the host uploaded to, the
           * page is `force-dynamic`, and an optimiser round trip in front of
           * the one image that makes this feel like an invitation is the worse
           * trade. `aspect-video` with `object-cover` means a portrait flyer
           * and a landscape one both leave the layout alone.
           */
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={presentation.flyerUrl}
            alt={event.title}
            className="aspect-video w-full bg-muted object-cover"
          />
        ) : (
          /*
           * No flyer is not a hole. A band in the event's accent gives the
           * card a top edge and a deliberate one, and is the one place the
           * host's colour shows on a page they have not illustrated.
           */
          <div aria-hidden className="h-2 w-full bg-primary" />
        )}

        <div className="p-5 sm:p-7">
          <p className="text-xs font-medium tracking-widest text-muted-foreground uppercase">
            You&apos;re invited
          </p>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
            {event.title}
          </h1>

          <dl className="mt-6 grid gap-4 sm:grid-cols-2">
            {event.startsAt ? (
              <Fact label="When">
                {formatInTimeZone(event.startsAt, zone)}{" "}
                {timeZoneAbbreviation(event.startsAt, zone)}
                {event.endsAt ? (
                  <span className="font-normal text-muted-foreground">
                    {" "}
                    until{" "}
                    {formatInTimeZone(event.endsAt, zone, {
                      dateStyle: undefined,
                      timeStyle: "short",
                    })}
                  </span>
                ) : null}
                {/*
                  The zone named in full under the time, not as a row of its
                  own. A guest reading this from another zone needs it; it is
                  not a fact about the party.
                */}
                <span className="mt-1 block text-xs font-normal text-muted-foreground">
                  Time zone: {zone}
                </span>
              </Fact>
            ) : (
              <Fact label="Time zone">{zone}</Fact>
            )}

            {event.location ? <Fact label="Where">{event.location}</Fact> : null}

            {event.rsvpDeadline ? (
              <Fact label="RSVP by">
                {formatInTimeZone(event.rsvpDeadline, zone)}{" "}
                {timeZoneAbbreviation(event.rsvpDeadline, zone)}
              </Fact>
            ) : null}

            {invitation.householdName ? (
              <Fact label="Invited">{invitation.householdName}</Fact>
            ) : null}
          </dl>

          {event.description ? (
            <p className="mt-6 border-t border-border pt-6 whitespace-pre-wrap text-muted-foreground">
              {event.description}
            </p>
          ) : null}
        </div>
      </article>

      {refusal ? (
        <Note tone="bad" role="alert">
          {refusal}
        </Note>
      ) : null}

      {saved ? (
        <Note tone="good" role="status">
          Thank you — your household&apos;s answer is saved.{" "}
          {keepThisLink ? (
            <>
              Keep this page&apos;s link to change it before the deadline. It is
              the only way back to this answer — opening the event link again
              would start a second household.
            </>
          ) : (
            <>
              You can come back to this link and change it any time before the
              deadline.
            </>
          )}
        </Note>
      ) : null}

      {cancelled ? (
        <Note tone="bad">
          This event has been cancelled, so it isn&apos;t taking responses. If
          you had already answered, there is nothing you need to do.
        </Note>
      ) : null}

      {unpublished ? (
        <Note>
          This event isn&apos;t open for responses yet. Keep the link — it will
          work once the host publishes it.
        </Note>
      ) : null}

      {closed && !cancelled ? (
        <Note tone="warn">
          The RSVP deadline for this event has passed, so responses are closed.
          Get in touch with the host directly if you still need to reach them.
        </Note>
      ) : null}

      {invitation.currentResponse ? (
        <Note>
          <span className="flex flex-wrap items-center gap-2">
            <span>Your household has answered</span>
            <Badge variant={ANSWER_TONE[invitation.currentResponse.status]}>
              {invitation.currentResponse.status}
            </Badge>
            {invitation.currentResponse.partySize === null ? null : (
              <span>
                for {invitation.currentResponse.partySize}{" "}
                {invitation.currentResponse.partySize === 1
                  ? "person"
                  : "people"}
              </span>
            )}
          </span>
          {open ? (
            <span className="mt-2 block text-muted-foreground">
              Sending a new answer replaces it — it never adds a second one.
            </span>
          ) : null}
        </Note>
      ) : null}

      {open && !mayAnswer ? (
        <Note>
          Your household answers with its own response link, which went to
          whoever set up your household here. This link shows you the
          invitation and the answer; it can&apos;t change it.
        </Note>
      ) : null}

      {open && mayAnswer ? (
        <RsvpForm
          token={token}
          householdMembers={invitation.householdMembers}
          maxPartySize={event.maxPartySize}
          askHouseholdName={invitation.tokenKind === "GENERAL_LINK"}
          currentResponse={invitation.currentResponse}
        />
      ) : null}
    </Shell>
  );
}
