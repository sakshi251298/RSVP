import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUserFromCookieStore } from "@/auth/session-cookie";
import { isUuid } from "@/lib/http";
import { getFamily, type MemberView } from "@/services/families";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  addMemberAction,
  deleteFamilyAction,
  removeMemberAction,
  renameFamilyAction,
  updateMemberAction,
} from "../actions";
import { Field, Notice, Problem } from "../fields";
import { memberCountLabel } from "../member-count";

/**
 * One household: who is in it, and which events it has been invited to.
 *
 * The read is `getFamily(id, user.id)` — id and owner together, in one query,
 * as the service insists. A household that is not the caller's is reported the
 * same way as one that does not exist, because the existence of somebody
 * else's household is itself private.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Household",
  robots: { index: false, follow: false },
};

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
      {children}
    </main>
  );
}

/**
 * One member's row: their details, an inline edit form, and removal.
 *
 * A retired member is shown, labelled, and still editable — they are part of
 * the household's history, and hiding them is how a host comes to believe the
 * app lost somebody.
 */
function Member({
  member,
  familyId,
  editing,
}: {
  member: MemberView;
  familyId: string;
  editing: boolean;
}) {
  const field = (name: string) => `${name}-${member.id}`;

  return (
    <li>
      <Card className="gap-3 py-4">
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex flex-wrap items-center gap-2">
            {member.name}
            {member.isActive ? null : (
              <Badge variant="warning">Retired</Badge>
            )}
          </CardTitle>
          {/*
            Every control in this row says whose row it is.

            A household of nine members is eighteen controls, and without a
            name of its own each one reads "Edit", "Remove", "Edit",
            "Remove" — so a screen-reader user pulling up the page's list of
            controls, which is how they navigate a page of repeated rows, gets
            eighteen entries and no way to tell which is Ravi's. A sighted host
            reads the row the button sits in; this is the same information,
            said. SC 2.4.6.

            The visible word stays *inside* the accessible name rather than
            being replaced by it (SC 2.5.3): a host using voice control says
            "click Remove" and this still matches.
          */}
          <div className="flex items-center gap-2">
            {editing ? (
              <Button asChild variant="ghost" size="sm">
                <Link
                  href={`/host/families/${familyId}`}
                  aria-label={`Cancel editing ${member.name}`}
                >
                  Cancel
                </Link>
              </Button>
            ) : (
              <Button asChild variant="outline" size="sm">
                <Link
                  href={`/host/families/${familyId}?editing=${member.id}`}
                  aria-label={`Edit ${member.name}`}
                >
                  Edit
                </Link>
              </Button>
            )}
            {/*
              A form, not a link: removing a member changes state, and a `GET`
              is exactly what a crawler or a link prefetcher issues.
            */}
            <form action={removeMemberAction}>
              <input type="hidden" name="familyId" value={familyId} />
              <input type="hidden" name="memberId" value={member.id} />
              <Button
                type="submit"
                variant="destructive"
                size="sm"
                aria-label={`Remove ${member.name} from this household`}
              >
                Remove
              </Button>
            </form>
          </div>
        </CardHeader>

        {editing ? (
          <CardContent>
            {/*
              A named form, which makes it a `form` landmark announced as
              "Edit Ravi" on entry. Without it the four fields inside read as
              "Name", "Email", "Phone", "Relationship" with nothing saying
              whose — and on a household page there may be nine such forms, one
              per member, every one of them worded identically.

              A `fieldset` with a `legend` would do the same job; a named form
              does it without adding a visible box to a row that is already a
              card inside a list item.
            */}
            <form
              action={updateMemberAction}
              aria-label={`Edit ${member.name}`}
              className="flex flex-col gap-4"
            >
              <input type="hidden" name="familyId" value={familyId} />
              <input type="hidden" name="memberId" value={member.id} />
              <Field
                label="Name"
                name="name"
                id={field("name")}
                defaultValue={member.name}
                required
                maxLength={200}
              />
              <Field
                label="Email (optional)"
                name="email"
                id={field("email")}
                type="email"
                defaultValue={member.email ?? ""}
                maxLength={320}
                hint="Clear this box to remove the address. A member without one still counts toward the household."
              />
              <Field
                label="Phone (optional)"
                name="phone"
                id={field("phone")}
                type="tel"
                defaultValue={member.phone ?? ""}
                maxLength={50}
              />
              <Field
                label="Relationship (optional)"
                name="relationship"
                id={field("relationship")}
                defaultValue={member.relationship ?? ""}
                maxLength={100}
                placeholder="Daughter"
              />
              <div className="flex items-center gap-3">
                <Button type="submit" aria-label={`Save changes to ${member.name}`}>
                  Save changes
                </Button>
              </div>
            </form>
          </CardContent>
        ) : (
          /*
            A description list, so each value says what it is.

            These are three unlabelled lines of other people's contact
            details: an address, a number, a relationship, in that order and
            distinguishable only by looking at them. Read aloud they were
            "ravi@example.test, plus one five five five oh one hundred,
            Father" — a string of facts about a relative with no indication of
            which fact is which, and a phone number read as a run of digits is
            the hardest of the three to guess at. The labels are visually
            hidden because a sighted host does not need them; the values are
            unchanged.
          */
          <CardContent className="text-sm text-muted-foreground">
            <dl className="flex flex-col gap-0.5">
              {/*
                "No email" rather than a blank: a member without an address is
                a normal member, and an empty line reads as missing data
                somebody ought to go and fix.
              */}
              <div>
                <dt className="sr-only">Email</dt>
                <dd>
                  {member.email ?? "No email — invited through the household"}
                </dd>
              </div>
              {member.phone ? (
                <div>
                  <dt className="sr-only">Phone</dt>
                  <dd>{member.phone}</dd>
                </div>
              ) : null}
              {member.relationship ? (
                <div>
                  <dt className="sr-only">Relationship</dt>
                  <dd>{member.relationship}</dd>
                </div>
              ) : null}
            </dl>
            {member.isActive ? null : (
              <span>
                Kept because a response already names them. They are not
                counted in this household and will not be invited again.
              </span>
            )}
          </CardContent>
        )}
      </Card>
    </li>
  );
}

export default async function FamilyPage({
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
  if (!user) {
    redirect(`/signin?next=${encodeURIComponent(`/host/families/${id}`)}`);
  }

  // A malformed id would reach the query as a `uuid` literal and raise 22P02.
  // It is a bad link, and it reads as the same "not found" an absent household
  // gets — the shape of an id is not worth confirming either.
  const result = isUuid(id) ? await getFamily(id, user.id) : { ok: false as const };

  if (!result.ok) {
    return (
      <Shell>
        {/*
          An `h1`, where this was a `CardTitle` — which renders an `h3`. A host
          who follows a stale link lands on this page, and the page had no
          level-one heading at all: nothing announcing what it is, and nothing
          for a screen-reader user jumping by heading level to land on. The
          automated audit did not catch it either, which is its own finding —
          see `tests/helpers/axe.ts`.
        */}
        <h1 className="text-2xl font-semibold">Household not found</h1>
        <Card className="mt-6 py-5">
          <CardContent className="text-sm text-muted-foreground">
            <p>
              Either this household does not exist, or it is not one of yours.
            </p>
            <p className="mt-3">
              <Link className="underline underline-offset-4" href="/host/families">
                Back to your households
              </Link>
            </p>
          </CardContent>
        </Card>
      </Shell>
    );
  }

  const family = result.value;
  const error = one("error");
  const editing = one("editing");
  const confirming = one("confirm") === "delete";

  const named = (memberId: string | null): MemberView | null =>
    memberId ? (family.members.find((m) => m.id === memberId) ?? null) : null;

  const retired = named(one("retired"));
  const added = named(one("added"));
  const savedMember = named(one("saved"));

  return (
    <Shell>
      <p className="text-sm">
        <Link className="text-muted-foreground underline underline-offset-4" href="/host/families">
          ← Your households
        </Link>
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{family.name}</h1>
        <Badge variant="muted">
          {memberCountLabel(family.activeMemberCount, family.memberCount)}
        </Badge>
      </div>

      {error === "name" ? <Problem>A name is required.</Problem> : null}
      {error === "email" ? (
        <Problem>
          That email address does not look like one. Leave the box empty if this
          member does not have an address — they still count toward the
          household.
        </Problem>
      ) : null}
      {error === "phone" ? <Problem>That phone number is too long.</Problem> : null}
      {error === "relationship" ? (
        <Problem>That relationship is too long.</Problem>
      ) : null}
      {error === "missing" ? (
        <Problem>That member no longer exists in this household.</Problem>
      ) : null}

      {/*
        The one distinction on this page that carries the product's meaning
        rather than its data. `removeMember` deletes a member nobody has ever
        counted and *deactivates* one an RSVP names, because hard-deleting the
        second rewrites what a host was told at the time — "4 attending: Asha,
        Dev, Mira, Ravi" has to keep meaning what it meant. The two outcomes
        therefore read differently here: a host who presses Remove, sees the
        name still in the list and is shown the word "Removed" will conclude
        the app is broken.
      */}
      {retired ? (
        <Notice
          takeFocus
          tone="warning"
          title={`${retired.name} has been retired, not deleted`}
        >
          A response to one of your events already names {retired.name}, so the
          record has been kept — deleting them would change what that household
          told you at the time. They no longer count toward this household and
          will not be included in future invitations.
        </Notice>
      ) : null}
      {one("removed") ? (
        <Notice takeFocus title="Member removed">
          No response had named them, so nothing of theirs was kept.
        </Notice>
      ) : null}
      {added ? (
        <Notice takeFocus>{added.name} was added to this household.</Notice>
      ) : null}
      {savedMember ? (
        <Notice takeFocus>{savedMember.name}&apos;s details were saved.</Notice>
      ) : null}
      {one("saved") === "name" ? (
        <Notice takeFocus>The household was renamed.</Notice>
      ) : null}

      <Card className="mt-8 gap-4 py-5">
        <CardHeader>
          {/* An `h2`: the only heading above it is the `h1`. See the list page. */}
          <h2 className="text-lg font-semibold">Household name</h2>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <form
            action={renameFamilyAction}
            className="flex flex-col gap-4 sm:flex-row sm:items-end"
          >
            <input type="hidden" name="familyId" value={family.id} />
            <Field
              className="sm:flex-1"
              label="Name"
              name="name"
              id="rename"
              defaultValue={family.name}
              required
              maxLength={200}
            />
            <Button type="submit" variant="secondary">
              Rename
            </Button>
          </form>

          {/*
            Deleting is two steps, and the second one is a POST. A confirmation
            step that is a query parameter rather than a `confirm()` dialog
            keeps it working with JavaScript off.
          */}
          {confirming ? (
            <div
              className="flex flex-col gap-3 rounded-md border border-destructive bg-destructive/10 px-4 py-3"
              /*
                Named as a group, so the two buttons inside it are not read as
                a loose "Yes, delete this household" and "Keep it" floating on
                a page that also offers Rename, Remove and Save. The red
                border says "this is the dangerous one" to a sighted host; the
                name says it to everybody else. The same shape the invitation
                screen uses for its revoke confirmation.
              */
              role="group"
              aria-label={`Confirm deleting ${family.name}`}
            >
              <p className="text-sm">
                Delete <strong>{family.name}</strong> and its{" "}
                {family.memberCount === 1
                  ? "1 member"
                  : `${family.memberCount} members`}
                ? This cannot be undone. Past responses from this household stay
                on your events.
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <form action={deleteFamilyAction}>
                  <input type="hidden" name="familyId" value={family.id} />
                  <Button type="submit" variant="destructive">
                    Yes, delete this household
                  </Button>
                </form>
                <Button asChild variant="ghost">
                  <Link href={`/host/families/${family.id}`}>Keep it</Link>
                </Button>
              </div>
            </div>
          ) : (
            <p className="text-sm">
              <Link
                className="text-destructive underline underline-offset-4"
                href={`/host/families/${family.id}?confirm=delete`}
              >
                Delete this household
              </Link>
            </p>
          )}
        </CardContent>
      </Card>

      <h2 className="mt-10 text-lg font-semibold">Members</h2>
      {family.members.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">
          Nobody in this household yet.
        </p>
      ) : (
        <ul className="mt-4 flex list-none flex-col gap-3 p-0">
          {family.members.map((member) => (
            <Member
              key={member.id}
              member={member}
              familyId={family.id}
              editing={editing === member.id}
            />
          ))}
        </ul>
      )}

      <Card className="mt-6 gap-4 py-5">
        <CardHeader>
          {/* An `h2`, as a sibling of "Members" and "Invited to" above it. */}
          <h2 className="text-lg font-semibold">Add a member</h2>
        </CardHeader>
        <CardContent>
          <form action={addMemberAction} className="flex flex-col gap-4">
            <input type="hidden" name="familyId" value={family.id} />
            <Field label="Name" name="name" required maxLength={200} />
            {/*
              Email is optional on purpose, and the hint says why. Children and
              relatives without an address of their own are exactly who this
              product exists to include: they are counted in the household and
              reached through whoever in it does have an address.
            */}
            <Field
              label="Email (optional)"
              name="email"
              type="email"
              maxLength={320}
              hint="Leave this blank for a child or a relative without one — a member with no email still counts toward the household and is invited through it."
            />
            <Field label="Phone (optional)" name="phone" type="tel" maxLength={50} />
            <Field
              label="Relationship (optional)"
              name="relationship"
              maxLength={100}
              placeholder="Daughter"
            />
            <div>
              <Button type="submit">Add member</Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <h2 className="mt-10 text-lg font-semibold">Invited to</h2>
      {family.invitedEvents.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">
          You have not invited this household to anything yet.
        </p>
      ) : (
        <ul className="mt-4 flex list-none flex-col gap-2 p-0 text-sm">
          {family.invitedEvents.map((event) => (
            <li key={event.id}>
              <Link
                className="underline underline-offset-4"
                href={`/host/events/${event.id}/dashboard`}
              >
                {event.title}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Shell>
  );
}
