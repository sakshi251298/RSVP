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
import { CONTROL, FieldError, errorId, fieldAria } from "@/app/host/events/fields";
import { STATUS_LABELS, STATUS_TONES, eventWhen } from "@/app/host/events/status";
import { MAX_ADDRESSES } from "@/services/invite-by-email";
import {
  inviteByEmailAction,
  inviteFamiliesAction,
  revokeInvitationAction,
} from "./actions";
import { REPORT_COOKIE, decodeReport, type QuickAddReport } from "./report";
import {
  deliverySummary,
  gapHeading,
  reached,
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
  scope,
}: {
  name: string;
  email: string | null;
  scope: "HOUSEHOLD" | "SELF" | null;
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
        What the link this person was sent can answer for. Said in words rather
        than with a colour or an icon, because it is the difference between a
        relative who answers for themselves and the one who can answer for
        everybody.
      */}
      <Badge
        variant={
          scope === "HOUSEHOLD"
            ? "warning"
            : scope === "SELF"
              ? "muted"
              : "destructive"
        }
      >
        {scope === "HOUSEHOLD"
          ? "answers for everyone"
          : scope === "SELF"
            ? "answers for self"
            : "no response link"}
      </Badge>
    </li>
  );
}

/**
 * The quick-add box: an address, or several, and nothing else to fill in.
 *
 * This is the first thing a new host meets, and before KAN-41 the only way
 * through this screen was Your households → create family → add member → back
 * here → tick a box: four screens to send one email.
 *
 * A plain `<textarea>` in a plain `<form action={...}>`, like every other form
 * on these screens, so one submission invites however many addresses the host
 * pasted and none of it depends on a bundle having arrived. The refusal lives
 * against the box rather than in a banner, because there is exactly one field
 * and "nothing was sent" is a fact about what is in it (SC 3.3.1).
 */
function QuickAdd({
  eventId,
  cancelled,
  error,
}: {
  eventId: string;
  cancelled: boolean;
  /** The refusal from `?error=`, when it is one about this box. */
  error: "no-addresses" | "too-many" | null;
}) {
  const refusal =
    error === "no-addresses"
      ? "Type at least one email address. Nothing was sent."
      : error === "too-many"
        ? `That is more than ${MAX_ADDRESSES} addresses. Nothing was sent — invite them in smaller batches, so the report of who was reached stays readable.`
        : null;

  return (
    <Card className="mt-8 gap-4 py-5">
      <CardHeader>
        <h2 className="text-lg font-semibold">Invite by email address</h2>
      </CardHeader>
      <CardContent>
        <form action={inviteByEmailAction} className="flex flex-col gap-4">
          <input type="hidden" name="eventId" value={eventId} />
          <div className="flex flex-col gap-1.5">
            <label
              className="text-sm font-medium text-foreground"
              htmlFor="addresses"
            >
              Email addresses
            </label>
            {/*
              `fieldAria` matches on the field's name, and the two refusals
              are named for what is wrong rather than for the box — so what it
              is handed below is the box's own name.
            */}
            <textarea
              id="addresses"
              name="addresses"
              rows={3}
              /*
                320 is one address; this box takes several, and the service
                refuses more than `MAX_ADDRESSES` of them with a sentence that
                says so. The cap here is only a backstop against a paste of a
                whole mailbox.
              */
              maxLength={MAX_ADDRESSES * 330}
              disabled={cancelled}
              className={`${CONTROL} min-h-24`}
              {...fieldAria("addresses", error === null ? null : "addresses", {
                hint: true,
              })}
            />
            <p className="text-xs text-muted-foreground" id="addresses-hint">
              One per line, or separated by commas. Up to {MAX_ADDRESSES} at a
              time.
            </p>
            {refusal ? (
              <FieldError id={errorId("addresses")} takeFocus>
                {refusal}
              </FieldError>
            ) : null}
          </div>
          <Button type="submit" className="self-start" disabled={cancelled}>
            Invite these addresses
          </Button>
          {/*
            Said before they press it, not discovered afterwards. A host who
            expects "invite one person" and gets a household they now own would
            reasonably think something went wrong — and the household is the
            thing that makes the rest of this screen work.
          */}
          <p className="text-xs text-muted-foreground">
            Each address becomes a household of one that you own, named from the
            address so you can rename it. Add the rest of the family whenever
            you like; the invitation already sent keeps working. An address that
            is already in one of your households invites that household instead.
          </p>
        </form>
      </CardContent>
    </Card>
  );
}

/**
 * What became of the addresses the host just typed.
 *
 * Per address, not a count, and that is the requirement rather than a
 * flourish: a host who is not told that an address matched a household they
 * already had sees one invitation where they expected two and types the
 * address again. The same goes the other way — the entry that was not an
 * address has to be named or the typo cannot be found.
 *
 * `fieldAria`'s sibling for outcomes: it takes focus, for the reason `Notice`
 * in `host/families/fields` sets out. It is a `role="status"` rather than an
 * `alert` because none of it is a failure; the refusals are against the box.
 */
function QuickAddSummary({
  report,
  households,
}: {
  report: QuickAddReport;
  /** Household id to name, from the guest list this page already loaded. */
  households: Map<string, string>;
}) {
  // Ids are resolved rather than trusted: a household deleted from the other
  // screen between the submission and this render has no name to show, and a
  // blank bullet is worse than one fewer.
  const named = (ids: string[]): string[] =>
    ids
      .map((id) => households.get(id))
      .filter((name): name is string => name !== undefined);

  const created = named(report.created);
  const matched = named(report.matched);
  const already = named(report.alreadyInvited);

  const Group = ({
    title,
    items,
    note,
  }: {
    title: string;
    items: string[];
    note?: string;
  }) => (
    <div>
      <p className="font-medium">{title}</p>
      <ul className="mt-1 flex list-none flex-col gap-0.5 p-0">
        {items.map((item) => (
          <li key={item} className="text-sm">
            {item}
          </li>
        ))}
      </ul>
      {note ? <p className="mt-1 text-xs">{note}</p> : null}
    </div>
  );

  return (
    <div
      role="status"
      tabIndex={-1}
      autoFocus
      className="mt-6 flex flex-col gap-3 rounded-md border border-border bg-muted px-4 py-3 text-sm text-foreground"
    >
      <strong className="font-semibold">Those addresses</strong>

      {created.length > 0 ? (
        <Group
          title={
            created.length === 1
              ? "One new household, invited:"
              : `${created.length} new households, invited:`
          }
          items={created}
          note="Named from the address as a starting point. Open a household to rename it or add the rest of the family — the invitation already sent keeps working."
        />
      ) : null}

      {matched.length > 0 ? (
        <Group
          title={
            matched.length === 1
              ? "One address was already in one of your households, so that household was invited rather than a second one being created:"
              : `${matched.length} of those addresses were already in one of your households, so those households were invited rather than second ones being created:`
          }
          items={matched}
          note="Everybody in each of them was emailed, not only the address you typed. Check the household below for who was reached."
        />
      ) : null}

      {already.length > 0 ? (
        <Group
          title={
            already.length === 1
              ? "One address is already on this guest list, so nothing was sent again:"
              : `${already.length} of those addresses are already on this guest list, so nothing was sent again:`
          }
          items={already}
          note="Use Re-send invitation beside the household below if you meant to send it again."
        />
      ) : null}

      {report.rejected.length > 0 ? (
        <Group
          title={
            report.rejected.length === 1
              ? "This is not an email address, so nobody was invited for it:"
              : "These are not email addresses, so nobody was invited for them:"
          }
          items={report.rejected}
          note="Everything else above was sent. Fix these and invite them on their own."
        />
      ) : null}

      {report.repeated > 0 ? (
        <p>
          {report.repeated === 1
            ? "One address was typed twice and was invited once."
            : `${report.repeated} addresses were typed more than once and were each invited once.`}
        </p>
      ) : null}
    </div>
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
  const people = reached(invitation.members, invitation.memberLinks);
  const emailByMember = new Map(
    invitation.members.withEmail.map((m) => [m.id, m.email]),
  );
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
              {people.map(({ member, scope }) => (
                <Recipient
                  key={member.id}
                  name={member.name}
                  email={member.email}
                  scope={scope}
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

        {/*
          One response link per person. There is no single "the" response link
          any more: that was the defect — the household's one credential went to
          whoever created the household, which for a host-built household is
          the host, so the guests could not answer.
        */}
        {!revoked
          ? invitation.memberLinks.map((link) => (
              <ResponseLink
                key={link.memberId}
                token={link.responseToken}
                household={invitation.familyName}
                person={link.name}
                scope={link.isPrimary ? "HOUSEHOLD" : "SELF"}
                sentTo={emailByMember.get(link.memberId) ?? null}
              />
            ))
          : null}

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

  /*
    The quick-add report. It is in a cookie rather than the query string
    because it is made of other people's email addresses — see `./report` —
    and the nonce in the URL is what ties it to this navigation. Read here
    rather than in a child so there is one `next/headers` call on the page.
  */
  const { cookies } = await import("next/headers");
  const report = decodeReport((await cookies()).get(REPORT_COOKIE)?.value, {
    eventId: event.id,
    nonce: one("report"),
  });
  const householdNames = new Map(
    invitations.map((invitation) => [invitation.familyId, invitation.familyName]),
  );

  /** The refusals that belong to the address box rather than to the page. */
  const boxError =
    error === "no-addresses" || error === "too-many" ? error : null;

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
      {/*
        Unreachable today — every role in this app holds `family:manage`, an
        administrator has relatives too. It is here because
        `services/families` puts the refusal in its result type rather than
        letting each caller forget to handle it, and a branch the type says
        can happen gets words rather than silence.
      */}
      {error === "forbidden" ? (
        <Problem>
          Your account is not permitted to keep households, so an address
          cannot be turned into one. Nothing was sent.
        </Problem>
      ) : null}

      {report ? (
        <QuickAddSummary report={report} households={householdNames} />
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

      {/*
        First, before the household tick-boxes, because it is the path a host
        with nobody listed yet can actually take — and because the tick-box
        list is empty until they have.
      */}
      <QuickAdd eventId={event.id} cancelled={cancelled} error={boxError} />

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
