import type { Metadata, Viewport } from "next";
import { publicInvitation } from "@/services/public-invitation";
import { responseTokenView } from "@/services/rsvp-response";
import {
  deadlinePassed,
  formatInTimeZone,
  timeZoneAbbreviation,
} from "@/domain/deadline";
import { RsvpForm } from "./rsvp-form";
import { pageStyles } from "./styles";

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

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: pageStyles }} />
      <main className="wrap">{children}</main>
    </>
  );
}

function Meta({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <p className="meta">
      <span className="meta-label">{label}</span>
      {children}
    </p>
  );
}

export default async function InvitePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  /**
   * Three credentials reach this page. Two of them may answer — the event's
   * general link and the household's response link — and the third, the
   * invitation link every member of the household holds, may only read.
   */
  const invitation =
    (await publicInvitation(token)) ?? (await responseTokenView(token));

  if (!invitation) {
    return (
      <Shell>
        <div className="card">
          <h1>Invitation not found</h1>
          <p>
            This link doesn&apos;t open anything. It may have been withdrawn, or
            it may have been copied incompletely — links sometimes break across
            two lines in an email.
          </p>
        </div>
      </Shell>
    );
  }

  const { event } = invitation;
  const zone = event.timezone;
  const now = new Date();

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

  return (
    <Shell>
      <article className="card">
        <h1>{event.title}</h1>

        {event.startsAt ? (
          <Meta label="When">
            {formatInTimeZone(event.startsAt, zone)}{" "}
            {timeZoneAbbreviation(event.startsAt, zone)}
            {event.endsAt
              ? ` — until ${formatInTimeZone(event.endsAt, zone, {
                  dateStyle: undefined,
                  timeStyle: "short",
                })}`
              : null}
          </Meta>
        ) : null}

        <Meta label="Time zone">{zone}</Meta>

        {event.location ? <Meta label="Where">{event.location}</Meta> : null}

        {event.rsvpDeadline ? (
          <Meta label="RSVP by">
            {formatInTimeZone(event.rsvpDeadline, zone)}{" "}
            {timeZoneAbbreviation(event.rsvpDeadline, zone)}
          </Meta>
        ) : null}

        {invitation.householdName ? (
          <Meta label="Invited">{invitation.householdName}</Meta>
        ) : null}

        {event.description ? (
          <p className="description">{event.description}</p>
        ) : null}
      </article>

      {cancelled ? (
        <p className="note closed">
          This event has been cancelled, so it isn&apos;t taking responses. If
          you had already answered, there is nothing you need to do.
        </p>
      ) : null}

      {unpublished ? (
        <p className="note">
          This event isn&apos;t open for responses yet. Keep the link — it will
          work once the host publishes it.
        </p>
      ) : null}

      {closed && !cancelled ? (
        <p className="note closed">
          The RSVP deadline for this event has passed, so responses are closed.
          Get in touch with the host directly if you still need to reach them.
        </p>
      ) : null}

      {invitation.currentResponse ? (
        <p className="note">
          Your household has already answered{" "}
          <strong>{invitation.currentResponse.status}</strong>
          {invitation.currentResponse.partySize === null
            ? ""
            : ` for ${invitation.currentResponse.partySize} ${
                invitation.currentResponse.partySize === 1 ? "person" : "people"
              }`}
          .{open ? " Sending a new answer replaces it — it never adds a second one." : ""}
        </p>
      ) : null}

      {open && !mayAnswer ? (
        <p className="note">
          Your household answers with its own response link, which went to
          whoever set up your household here. This link shows you the
          invitation and the answer; it can&apos;t change it.
        </p>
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
