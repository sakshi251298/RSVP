import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import { families, familyMembers, invitations } from "@/db/schema";
import { requirePermission } from "@/services/authorization";
import { requireVerified } from "@/services/email-verification";
import { hostedEvent } from "@/services/events";
import { createFamily, addMember } from "@/services/families";
import { inviteFamily } from "@/services/invitations";

/**
 * Inviting somebody the host has only an address for.
 *
 * **Each address becomes a household of one, owned by the host.** Nothing here
 * invents a second kind of guest: the household stays the unit of invitation,
 * so one answer per household, `UNIQUE(event_id, family_id)`, the owner's
 * response credential, one dashboard row per household and headcounts that
 * count people all keep working untouched. A household of one satisfies every
 * one of them. The alternative — an "invite an individual" path beside the
 * family one — would fork the model the whole product rests on.
 *
 * These are real host-owned households, not the ad-hoc rows
 * `createAdHocHousehold` makes for guests who arrive through the general link:
 * those have `source: "GENERAL_LINK"`, `owner_id: null` and `is_ad_hoc`, and
 * belong to nobody's household list. A household made here appears under Your
 * households, can be renamed, and can have the rest of the family added to it
 * later — with the invitation already sent still working, because the token is
 * derived from the invitation and nothing about the household's membership
 * rotates it.
 */

const addressSchema = z.string().trim().min(3).max(320).email();

/** One submission's worth. Beyond this the host is pasting a mailing list. */
export const MAX_ADDRESSES = 20;

export type QuickInviteOutcome =
  /** A new one-person household, invited. */
  | { address: string; outcome: "CREATED"; familyId: string; familyName: string }
  /** The address was already in one of the host's households; that one was invited. */
  | { address: string; outcome: "MATCHED"; familyId: string; familyName: string }
  /** Its household is already on this event's guest list; nothing was sent. */
  | {
      address: string;
      outcome: "ALREADY_INVITED";
      familyId: string;
      familyName: string;
    }
  /** The same address twice in one paste. Invited once. */
  | { address: string; outcome: "REPEATED" }
  /** Not an email address. Reported, and the rest of the submission still sent. */
  | { address: string; outcome: "REJECTED" };

export type InviteByEmailResult =
  | { ok: true; results: QuickInviteOutcome[] }
  | { ok: false; reason: "NOT_FOUND" }
  /**
   * The household went away between being matched (or created) and being
   * invited — a concurrent delete from the household screen, and the only way
   * `inviteFamily` can refuse one of these. Reported as its own reason rather
   * than folded into `NOT_FOUND`, which on this screen means the *event*.
   */
  | { ok: false; reason: "FAMILY_NOT_FOUND" }
  | { ok: false; reason: "EVENT_CANCELLED" }
  | { ok: false; reason: "EMAIL_UNVERIFIED" }
  | { ok: false; reason: "FORBIDDEN" }
  | { ok: false; reason: "NONE_GIVEN" }
  | { ok: false; reason: "TOO_MANY" };

/**
 * The addresses out of one box, in the order the host typed them.
 *
 * Commas, semicolons and newlines all separate, because a host pastes whatever
 * their mail client gave them. Nothing is validated here: a malformed entry has
 * to survive as far as the report so the host is told which one it was.
 */
export function splitAddresses(input: string): string[] {
  return input
    .split(/[\s,;]+/)
    .map((part) => part.trim())
    .filter((part) => part !== "");
}

/**
 * A household name out of an address, as a starting point the host can change.
 *
 * An address is not a name, and "Guest" is not one either — it tells the host
 * nothing and it is the same for everybody. The part before the `@` is at least
 * the guest's own word for themselves. A `+tag` is dropped and the usual
 * separators become spaces, so `sam.patel+rsvp@` reads as "sam patel's
 * household" rather than as a mailbox.
 */
export function householdNameFor(address: string): string {
  return `${memberNameFor(address)}'s household`;
}

/** The same starting point, for the one person in it. */
export function memberNameFor(address: string): string {
  const local = address.slice(0, address.lastIndexOf("@"));
  const untagged = local.split("+")[0] || local;
  return untagged.replace(/[._-]+/g, " ").trim() || local;
}

/**
 * The host's own household holding this address, if there is one.
 *
 * Scoped by `owner_id`, like every other read of a household in this codebase,
 * and that scope is doing two jobs here rather than one. It keeps another
 * host's relatives unreachable — matching against them would attach somebody
 * else's household, and its members' contact details, to this host's event on
 * the strength of a typed address. And it excludes the ad-hoc rows the general
 * link creates, which have `owner_id: null`: those are not anybody's household
 * and must not be quietly adopted by the first host who types the address.
 *
 * `is_ad_hoc` is checked as well, belt and braces, because a null owner is the
 * reason they are excluded today and not a guarantee about tomorrow.
 *
 * Case-folded on both sides: member addresses are free text the host typed
 * into the household screen, so unlike `users.email` they are not stored
 * normalised, and `Ravi@` must match `ravi@` or the duplicate this function
 * exists to prevent walks straight through.
 *
 * Oldest household first, so a host who has somehow listed one address in two
 * of their households gets the same answer every time.
 */
async function matchingHousehold(
  hostId: string,
  address: string,
): Promise<{ id: string; name: string } | null> {
  const [row] = await getDb()
    .select({ id: families.id, name: families.name })
    .from(families)
    .innerJoin(familyMembers, eq(familyMembers.familyId, families.id))
    .where(
      and(
        eq(families.ownerId, hostId),
        eq(families.isAdHoc, false),
        sql`lower(${familyMembers.email}) = ${address}`,
      ),
    )
    .orderBy(asc(families.createdAt), asc(families.id))
    .limit(1);
  return row ?? null;
}

/** Whether this household is already on the event's guest list, unrevoked. */
async function alreadyInvited(
  eventId: string,
  familyId: string,
): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: invitations.id })
    .from(invitations)
    .where(
      and(
        eq(invitations.eventId, eventId),
        eq(invitations.familyId, familyId),
        isNull(invitations.revokedAt),
      ),
    )
    .limit(1);
  return row !== undefined;
}

export async function inviteByEmail(
  eventId: string,
  hostId: string,
  input: string | string[],
  now: Date = new Date(),
): Promise<InviteByEmailResult> {
  const raw = (Array.isArray(input) ? input : [input]).flatMap(splitAddresses);
  if (raw.length === 0) return { ok: false, reason: "NONE_GIVEN" };
  if (raw.length > MAX_ADDRESSES) return { ok: false, reason: "TOO_MANY" };

  /*
    Every refusal that is about the event or the account rather than about one
    address is settled here, before a single row is written.

    Order matters and it is `inviteFamily`'s order, for `inviteFamily`'s
    reasons: the verification gate first, so an unverified caller cannot use
    the difference between its refusal and a 404 to find out which event ids
    exist. Doing these up front is not an optimisation — a cancelled event that
    refused the invite after the household existed would leave the host with a
    household they never asked to create, no invitation, and every reason to
    try again and make another.
  */
  const verified = await requireVerified(hostId);
  if (!verified.ok) return verified;

  const permitted = await requirePermission(hostId, "family:manage");
  if (!permitted.ok) return permitted;

  const event = await hostedEvent(eventId, hostId);
  if (!event) return { ok: false, reason: "NOT_FOUND" };
  if (event.status === "CANCELLED") return { ok: false, reason: "EVENT_CANCELLED" };

  const results: QuickInviteOutcome[] = [];
  const seen = new Set<string>();

  for (const entry of raw) {
    const parsed = addressSchema.safeParse(entry);
    if (!parsed.success) {
      results.push({ address: entry, outcome: "REJECTED" });
      continue;
    }
    const address = parsed.data.toLowerCase();

    // The same address twice in one paste is a slip, not an instruction to
    // make two households. Reported rather than dropped, so the host is not
    // left counting the report against what they typed and finding it short.
    if (seen.has(address)) {
      results.push({ address, outcome: "REPEATED" });
      continue;
    }
    seen.add(address);

    const existing = await matchingHousehold(hostId, address);

    if (existing) {
      // Already on the guest list: say so rather than sending again. The host
      // typed an address to get somebody invited, and they already are —
      // re-sending the household's mail is a different instruction, and the
      // "Re-send invitation" button beside the household is where it lives.
      if (await alreadyInvited(eventId, existing.id)) {
        results.push({
          address,
          outcome: "ALREADY_INVITED",
          familyId: existing.id,
          familyName: existing.name,
        });
        continue;
      }

      const invited = await inviteFamily(eventId, hostId, existing.id, now);
      if (!invited.ok) return invited;
      results.push({
        address,
        outcome: "MATCHED",
        familyId: existing.id,
        familyName: existing.name,
      });
      continue;
    }

    const name = householdNameFor(address);
    const created = await createFamily(hostId, name);
    if (!created.ok) return created;
    const familyId = created.value.id;

    // The one person in it, named from the address for the same reason the
    // household is: the host has nothing else to go on, and a blank or a
    // "Guest" would be the same for everybody they ever quick-add.
    await addMember(familyId, hostId, { name: memberNameFor(address), email: address });

    const invited = await inviteFamily(eventId, hostId, familyId, now);
    if (!invited.ok) return invited;

    results.push({
      address,
      outcome: "CREATED",
      familyId,
      familyName: created.value.name,
    });
  }

  return { ok: true, results };
}
