import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { currentUserFromCookieStore } from "@/auth/session-cookie";
import { getEvent } from "@/services/events";
import { listFamilies } from "@/services/families";
import { listInvitations, type InvitationView } from "@/services/invitations";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice, Problem } from "@/app/host/families/fields";
import { STATUS_LABELS, STATUS_TONES, eventWhen } from "@/app/host/events/status";
import { inviteFamiliesAction, revokeInvitationAction } from "./actions";
import {
  deliverySummary,
  gapHeading,
  reached,
  responseLinkRecipient,
} from "./delivery";
import { GeneralLink, ResponseLink, ViewLink } from "./links";

/**
 * The host's guest list for one event: who has been invited, who actually heard
 * about it, and the links that make it work.
 *
 * Every read goes through a service that scopes its own query by host —
 * `getEvent(id, user.id)` and `listInvitations(id, user.id)` — so there is no
 * fetch on this page that does not carry the caller's id. An event that is not
 * the caller's is a 404, exactly as the API reports it: that somebody else's
 * event exists is itself private.
 *
 * Three things on this page are load-bearing and none of them are decoration:
 *
 *   1. **The delivery report.** Every household says who was emailed and who
 *      was not reached for want of an address. Silently emailing four of six
 *      people is the failure this product exists to avoid, so the gap is on the
 *      screen permanently, not in a confirmation the next refresh discards.
 *   2. **The two link kinds are kept apart.** See `./links` — the view link and
 *      the response link look identical and do different things.
 *   3. **Revoking says what it does before it does it.** A revoked household
 *      stays on the list, marked, rather than vanishing.
 *
 * Every form is a plain `<form action={...}>` over native elements, so the
 * screen works with JavaScript off or still arriving — including the revoke
 * confirmation, which is a second page state rather than a dialog.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Invitations",
  robots: { index: false, follow: false },
};

const path = (eventId: string) => `/host/events/${eventId}/invitations`;

/** A member's name with the address the message went to, when there is one. */
function Recipient({
  name,
  email,
  holdsResponseLink,
}: {
  name: string;
  email: string | null;
  holdsResponseLink: boolean;
}) {
  return (
    <li className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
      <span className="text-foreground">{name}</span>
      {/*
        The address says it is an address. A sighted host reads two sizes of
        grey and knows which is the name and which the email; read aloud it was
        "Ravi ravi at example dot test response link" — three facts about
        somebody's relative run together, and this is the list a host checks to
        see who actually got the mail.
      */}
      {email ? (
        <span className="text-xs text-muted-foreground">
          <span className="sr-only">emailed at </span>
          {email}
        </span>
      ) : null}
      {/*
        Which of the two links this person was sent. Said in words rather than
        with a colour or an icon, because it is the difference between a
        relative who can read the invitation and the one person who can answer
        for everybody.
      */}
      <Badge variant={holdsResponseLink ? "warning" : "muted"}>
        {holdsResponseLink ? "response link" : "view only"}
      </Badge>
    </li>
  );
}

function Household({
  invitation,
  ownerEmail,
  timezone,
  confirmingRevoke,
}: {
  invitation: InvitationView;
  ownerEmail: string;
  timezone: string;
  confirmingRevoke: boolean;
}) {
  const revoked = invitation.revokedAt !== null;
  const sentTo = responseLinkRecipient(
    invitation.members,
    ownerEmail,
    invitation.responseToken !== null,
  );
  const people = reached(invitation.members, sentTo);
  const gaps = invitation.members.withoutEmail;
  const lastSent = eventWhen(invitation.lastSentAt, timezone);

  return (
    <Card className="gap-3 py-4">
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
        <CardTitle>{invitation.familyName}</CardTitle>
        {/*
          A revoked household is marked, not removed. A host who withdraws an
          invitation and then cannot find the household concludes they imagined
          it — and they have lost the record that it was ever invited.
        */}
        <Badge variant={revoked ? "destructive" : "success"}>
          {revoked ? "Revoked" : "Invited"}
        </Badge>
      </CardHeader>

      <CardContent className="flex flex-col gap-3">
        {revoked ? (
          <p className="text-sm text-muted-foreground">
            Withdrawn{" "}
            {eventWhen(invitation.revokedAt, timezone) ?? ""}. Both of this
            household&rsquo;s links have stopped working, and nobody in it can
            answer. Inviting them again issues the same links afresh.
          </p>
        ) : null}

        <p className="text-sm text-muted-foreground">
          {deliverySummary(invitation.members)}
          {lastSent ? ` Last sent ${lastSent}.` : ""}
        </p>

        {people.length > 0 ? (
          <div>
            <h4 className="text-xs font-semibold tracking-wide uppercase text-muted-foreground">
              Emailed ({people.length})
            </h4>
            <ul className="mt-1 flex list-none flex-col gap-1 p-0">
              {people.map(({ member, holdsResponseLink }) => (
                <Recipient
                  key={member.id}
                  name={member.name}
                  email={member.email}
                  holdsResponseLink={holdsResponseLink}
                />
              ))}
            </ul>
          </div>
        ) : null}

        {/*
          The gap, named. A member without an email is not an error and is not
          hidden: it is the one thing on this page the host can actually fix,
          and they can only fix it if they are told who it is.
        */}
        {gaps.length > 0 ? (
          <div className="rounded-md border border-warning bg-warning/10 px-3 py-2.5">
            <h4 className="text-xs font-semibold tracking-wide uppercase text-foreground">
              {gapHeading(gaps.length)}
            </h4>
            <ul className="mt-1 flex list-none flex-col gap-0.5 p-0">
              {gaps.map((member) => (
                <li key={member.id} className="text-sm text-foreground">
                  {member.name}
                </li>
              ))}
            </ul>
            <p className="mt-1.5 text-xs text-foreground">
              {gaps.length === 1 ? "This person was" : "These people were"} not
              emailed, because{" "}
              {gaps.length === 1 ? "there is" : "there are"} no address to send
              to.{" "}
              <Link
                className="underline underline-offset-4"
                href={`/host/families/${invitation.familyId}`}
              >
                Add an address
              </Link>{" "}
              and invite the household again, or pass the view link on yourself.
            </p>
          </div>
        ) : null}

        {!revoked && invitation.invitationToken ? (
          <ViewLink
            token={invitation.invitationToken}
            household={invitation.familyName}
          />
        ) : null}

        {!revoked && invitation.responseToken ? (
          <ResponseLink
            token={invitation.responseToken}
            household={invitation.familyName}
            sentTo={sentTo}
          />
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          {/*
            Re-sending is the same call as inviting: the service is idempotent
            per household on purpose, so it keeps the existing links — a link
            already sitting in somebody's inbox must not stop working because
            the host pressed the button again — and only sends the mail again.
          */}
          <form action={inviteFamiliesAction}>
            <input type="hidden" name="eventId" value={invitation.eventId} />
            <input type="hidden" name="familyId" value={invitation.familyId} />
            {/*
              Named for its household, like Revoke beside it and like the copy
              buttons above it. This page is one card per household, so without
              it a guest list of ten reads as ten identical "Re-send
              invitation" entries in a screen reader's control list — and
              re-sending is a mail to somebody's relatives. SC 2.4.6. The
              visible words stay inside the name, for SC 2.5.3.
            */}
            <Button
              type="submit"
              variant="outline"
              size="sm"
              aria-label={
                revoked
                  ? `Invite again: ${invitation.familyName}`
                  : `Re-send invitation to ${invitation.familyName}`
              }
            >
              {revoked ? "Invite again" : "Re-send invitation"}
            </Button>
          </form>

          {!revoked ? (
            /*
              Step one of two. A link rather than a button, because asking to
              see the confirmation changes nothing — and a page state rather
              than a dialog, because the confirmation has to work with
              JavaScript off.
            */
            <Button asChild variant="outline" size="sm">
              <Link
                href={`${path(invitation.eventId)}?revoke=${invitation.id}`}
                aria-label={`Revoke the invitation for ${invitation.familyName}`}
              >
                Revoke
              </Link>
            </Button>
          ) : null}
        </div>

        {confirmingRevoke ? (
          <div
            className="flex flex-col gap-2 rounded-md border border-destructive bg-destructive/10 px-3 py-3"
            role="group"
            aria-label={`Confirm revoking ${invitation.familyName}`}
          >
            <strong className="text-sm font-semibold text-foreground">
              Revoke {invitation.familyName}&rsquo;s invitation?
            </strong>
            {/*
              Said plainly, from the guest's side, because that is where the
              damage lands: the links in their inbox stop working and they are
              not told why.
            */}
            <p className="text-sm text-foreground">
              Both links already in this household&rsquo;s inboxes will stop
              working immediately. Anyone who opens one is told the invitation
              has been withdrawn, and the household can no longer answer. Any
              answer they have already given is kept, and you can invite them
              again later.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <form action={revokeInvitationAction}>
                <input type="hidden" name="eventId" value={invitation.eventId} />
                <input
                  type="hidden"
                  name="invitationId"
                  value={invitation.id}
                />
                <Button type="submit" variant="destructive" size="sm">
                  Yes, revoke it
                </Button>
              </form>
              <Button asChild variant="outline" size="sm">
                <Link href={path(invitation.eventId)}>Keep the invitation</Link>
              </Button>
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

export default async function InvitationsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const search = await searchParams;
  const one = (key: string): string | null => {
    const value = search[key];
    if (Array.isArray(value)) return value[0] ?? null;
    return value ?? null;
  };

  const user = await currentUserFromCookieStore();
  if (!user) redirect(`/signin?next=${encodeURIComponent(path(id))}`);

  const found = await getEvent(id, user.id);
  if (!found.ok) notFound();
  const event = found.value;

  const guests = await listInvitations(id, user.id);
  if (!guests.ok) notFound();
  const invitations = guests.value;

  const families = await listFamilies(user.id);
  const invited = new Set(invitations.map((i) => i.familyId));
  const uninvited = families.filter((family) => !invited.has(family.id));

  const cancelled = event.status === "CANCELLED";
  const error = one("error");
  const sent = one("sent");
  const revoking = one("revoke");

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
      <p className="text-sm text-muted-foreground">
        <Link
          className="underline underline-offset-4"
          href={`/host/events/${event.id}/dashboard`}
        >
          {event.title}
        </Link>
      </p>
      <div className="mt-1 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">Invitations</h1>
        <Badge variant={STATUS_TONES[event.status]}>
          {STATUS_LABELS[event.status]}
        </Badge>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        A household is the unit of invitation: invite one and everybody in it
        hears about the event, and the household answers once.
      </p>

      {/*
        The service refuses an invite to a cancelled event with
        `EVENT_CANCELLED`, and the reason is what the host needs — a generic
        failure would leave them pressing the button again.
      */}
      {error === "cancelled" ? (
        <Problem>
          This event is cancelled, so nobody else can be invited to it. Nothing
          was sent. Publish the event again first if it is going ahead after
          all.
        </Problem>
      ) : null}
      {error === "unverified" ? (
        <Problem>
          Confirm your own email address before inviting anybody. Nothing was
          sent.
        </Problem>
      ) : null}
      {error === "none-chosen" ? (
        <Problem>
          Choose at least one household to invite. Nothing was sent.
        </Problem>
      ) : null}
      {error === "missing" ? (
        <Problem>
          That household no longer exists, or it is not one of yours. Nothing
          was sent.
        </Problem>
      ) : null}

      {sent ? (
        <Notice takeFocus title="Invitations sent">
          Check each household below for who was emailed and who could not be
          reached.
        </Notice>
      ) : null}
      {one("revoked") ? (
        <Notice takeFocus tone="danger" title="Invitation revoked">
          That household&rsquo;s links no longer work. The household is still
          listed below, marked as revoked.
        </Notice>
      ) : null}

      {cancelled ? (
        <Notice tone="warning" title="This event is cancelled">
          No new households can be invited. Guests who open a link they already
          have are told the event is off.
        </Notice>
      ) : null}

      {event.generalLinkToken ? (
        <section className="mt-8 flex flex-col gap-2">
          <h2 className="text-lg font-semibold">The public link</h2>
          <GeneralLink token={event.generalLinkToken} />
        </section>
      ) : null}

      <Card className="mt-8 gap-4 py-5">
        <CardHeader>
          {/*
            An `h2`, where this was a `CardTitle` — which renders an `h3`.
            When the event has a general link there is an `h2` above it and the
            outline held; with no general link the "The public link" section
            is not drawn, and the first heading after the `h1` was this `h3`.
            So the outline of this page depended on whether one optional
            section happened to be present, which is not a thing to leave to
            chance on the screen that holds forty controls.
          */}
          <h2 className="text-lg font-semibold">Invite households</h2>
        </CardHeader>
        <CardContent>
          {uninvited.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {families.length === 0 ? (
                <>
                  You have no households yet.{" "}
                  <Link
                    className="underline underline-offset-4"
                    href="/host/families"
                  >
                    Add one
                  </Link>{" "}
                  and list the people in it — you only do that once.
                </>
              ) : (
                <>
                  Every one of your households has been invited. Re-send or
                  revoke them below, or{" "}
                  <Link
                    className="underline underline-offset-4"
                    href="/host/families"
                  >
                    add another household
                  </Link>
                  .
                </>
              )}
            </p>
          ) : (
            /*
              Checkboxes and one submit, so "invite one or several" is a single
              submission and needs no JavaScript to collect the choices.
            */
            <form action={inviteFamiliesAction} className="flex flex-col gap-4">
              <input type="hidden" name="eventId" value={event.id} />
              <fieldset className="flex flex-col gap-2 border-0 p-0">
                <legend className="text-sm font-medium text-foreground">
                  Which households?
                </legend>
                <ul className="mt-1 flex list-none flex-col gap-2 p-0">
                  {uninvited.map((family) => (
                    <li key={family.id}>
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          name="familyId"
                          value={family.id}
                          className="size-4 accent-primary"
                          disabled={cancelled}
                        />
                        <span className="text-foreground">{family.name}</span>
                        <span className="text-xs text-muted-foreground">
                          {family.activeMemberCount === 1
                            ? "1 person"
                            : `${family.activeMemberCount} people`}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              </fieldset>
              <Button type="submit" className="self-start" disabled={cancelled}>
                Send invitations
              </Button>
              <p className="text-xs text-muted-foreground">
                Everyone in each household with an email address gets a message.
                Anyone without one is listed here afterwards so you can ask them
                for an address.
              </p>
            </form>
          )}
        </CardContent>
      </Card>

      <h2 className="mt-10 text-lg font-semibold">
        {invitations.length === 1
          ? "1 household invited"
          : `${invitations.length} households invited`}
      </h2>

      {invitations.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">
          Nobody has been invited yet. Choose a household above.
        </p>
      ) : (
        <ul className="mt-4 flex list-none flex-col gap-3 p-0">
          {invitations.map((invitation) => (
            <li key={invitation.id}>
              <Household
                invitation={invitation}
                ownerEmail={user.email}
                timezone={event.timezone}
                confirmingRevoke={revoking === invitation.id}
              />
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
