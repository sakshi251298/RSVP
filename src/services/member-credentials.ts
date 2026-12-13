import { randomUUID } from "node:crypto";
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import { getDb, type Executor } from "@/db/client";
import { familyMembers, rsvpTokens } from "@/db/schema";
import { deriveToken, hashToken } from "@/lib/tokens";

/**
 * The response credential, per member.
 *
 * Before KAN-44 there was one per household and it went to `families.owner_id`
 * — the account that created the household, which when a host builds
 * households for their guests is the host. Inviting The Patels therefore sent
 * the host the link that answers and every Patel a link that could only look.
 * In an RSVP product the guest could not answer their own invitation.
 *
 * So the subject of the credential is the person. One per active member, minted
 * with the invitation and again for anybody who joins the household later. The
 * host gets none: they invite, re-send, revoke and read.
 *
 * **One token kind.** A member's link is `deriveToken("rsvp", rowId, version)`,
 * the same kind the ad-hoc household's own credential uses, and nothing about
 * the main member is encoded in it. What the holder may do is read off
 * `family_members.is_primary` when the token is resolved, which is why
 * promoting a different member reissues nothing and why revocation and rotation
 * keep using the machinery that was already here.
 */

export interface MemberCredential {
  memberId: string;
  name: string;
  email: string | null;
  /** True for the household's main member, who may set every member's attendance. */
  isPrimary: boolean;
  /** This member's response link, derived from the row rather than stored. */
  responseToken: string;
}

const toCredential = (row: {
  memberId: string;
  name: string;
  email: string | null;
  isPrimary: boolean;
  tokenId: string;
  tokenVersion: number;
}): MemberCredential => ({
  memberId: row.memberId,
  name: row.name,
  email: row.email,
  isPrimary: row.isPrimary,
  responseToken: deriveToken("rsvp", row.tokenId, row.tokenVersion),
});

/**
 * Every live credential this invitation has issued, one per active member.
 *
 * Derived from the rows rather than read out of them, so repeated reads hand
 * the host the same links and nothing usable is stored. Oldest member first —
 * the order the household is listed in everywhere else.
 */
export async function memberCredentials(
  invitationId: string,
  executor: Executor = getDb(),
): Promise<MemberCredential[]> {
  const rows = await executor
    .select({
      memberId: familyMembers.id,
      name: familyMembers.name,
      email: familyMembers.email,
      isPrimary: familyMembers.isPrimary,
      tokenId: rsvpTokens.id,
      tokenVersion: rsvpTokens.tokenVersion,
    })
    .from(rsvpTokens)
    .innerJoin(familyMembers, eq(familyMembers.id, rsvpTokens.familyMemberId))
    .where(
      and(
        eq(rsvpTokens.invitationId, invitationId),
        isNull(rsvpTokens.revokedAt),
        eq(familyMembers.isActive, true),
      ),
    )
    .orderBy(asc(familyMembers.createdAt), asc(familyMembers.id));

  return rows.map(toCredential);
}

/**
 * Give every active member of the household a credential, and change nothing
 * for the ones that already have one.
 *
 * Idempotent, and that is the whole design rather than a convenience. It is
 * called on the first invite and on every re-send, so:
 *
 *   - a link already sitting in somebody's inbox keeps working — the insert
 *     conflicts and does nothing, and the token is derived from the surviving
 *     row; and
 *   - a member the host added after the first invite gets one on the re-send,
 *     with no backfill and no separate code path.
 *
 * The conflict target is the partial unique index on
 * (invitation_id, family_member_id) WHERE revoked_at IS NULL — so a rotation,
 * which revokes the old row and inserts a new one, is not blocked by it.
 *
 * It takes an executor so the caller owns the transaction boundary: an ad-hoc
 * household's rows have to commit with the answer that caused them.
 */
export async function issueMemberCredentials(
  invitationId: string,
  familyId: string,
  executor: Executor = getDb(),
): Promise<MemberCredential[]> {
  const members = await executor
    .select({ id: familyMembers.id })
    .from(familyMembers)
    .where(
      and(eq(familyMembers.familyId, familyId), eq(familyMembers.isActive, true)),
    )
    .orderBy(asc(familyMembers.createdAt), asc(familyMembers.id));

  if (members.length > 0) {
    // Ids are minted here so the tokens can be derived from them before the
    // rows exist — the same pattern `services/invitations` uses.
    await executor
      .insert(rsvpTokens)
      .values(
        members.map((member) => {
          const id = randomUUID();
          return {
            id,
            invitationId,
            familyMemberId: member.id,
            tokenVersion: 1,
            tokenHash: hashToken(deriveToken("rsvp", id, 1)),
          };
        }),
      )
      .onConflictDoNothing({
        target: [rsvpTokens.invitationId, rsvpTokens.familyMemberId],
        // The index's own predicate, repeated so Postgres can infer it.
        where: and(
          isNull(rsvpTokens.revokedAt),
          isNotNull(rsvpTokens.familyMemberId),
        ),
      });
  }

  return memberCredentials(invitationId, executor);
}

/**
 * The credential that belongs to a household rather than to a person: the one
 * an unlisted guest is given for the ad-hoc household created around their
 * answer. It has no member, because an unlisted guest has none.
 *
 * Kept separate from `memberCredentials` so no caller can hand a household's
 * credential to a member, or a member's to a household, by reading "some
 * token" out of one list.
 */
export async function householdCredential(
  invitationId: string,
  executor: Executor = getDb(),
): Promise<string | null> {
  const [row] = await executor
    .select({ id: rsvpTokens.id, version: rsvpTokens.tokenVersion })
    .from(rsvpTokens)
    .where(
      and(
        eq(rsvpTokens.invitationId, invitationId),
        isNull(rsvpTokens.revokedAt),
        isNull(rsvpTokens.familyMemberId),
      ),
    )
    .orderBy(asc(rsvpTokens.createdAt))
    .limit(1);

  return row ? deriveToken("rsvp", row.id, row.version) : null;
}
