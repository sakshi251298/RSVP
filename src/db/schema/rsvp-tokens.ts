import {
  pgTable,
  uuid,
  text,
  integer,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { and, isNull, isNotNull } from "drizzle-orm";
import { invitations } from "./invitations";
import { familyMembers } from "./family-members";

/**
 * The response credential: it authorizes **writing attendance** against one
 * invitation, and since KAN-44 there is one per household *member* rather than
 * one per household issued to its owner.
 *
 * `familyMemberId` says whose it is, and is the only thing that distinguishes
 * the two cases this table now holds:
 *
 *   - **set** — a member of an invited household. What the holder may do is
 *     resolved from `family_members.is_primary` at lookup: the main member sets
 *     any member of their household, everybody else sets only themselves.
 *     There is deliberately **no second token kind** for the main member, so
 *     promoting somebody else reissues nothing.
 *   - **NULL** — the ad-hoc household an unlisted guest gets on the event's
 *     general link. It has no members to attend, so its credential belongs to
 *     the household and governs the party size the guest typed. Unchanged.
 *
 * The host holds neither. `families.owner_id` is whoever created the household,
 * which when a host builds households for their guests is the host — and the
 * defect KAN-43 opens with is that this table used to be keyed on that.
 *
 * It hangs off the invitation, not the RSVP, because a member needs a response
 * link before any response exists. It is separate from the invitation token and
 * independently revocable and rotatable (`revokedAt`, plus a new row to rotate),
 * so a leaked link can be killed without un-inviting the household.
 */
export const rsvpTokens = pgTable(
  "rsvp_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    invitationId: uuid("invitation_id")
      .notNull()
      .references(() => invitations.id, { onDelete: "cascade" }),
    /**
     * Whose credential this is, or NULL for an ad-hoc household's own. A
     * member's row is deleted with the member: a retired member keeps their
     * row (retirement is `is_active`, not a delete), but a member the host
     * deletes outright should not leave a working link behind.
     */
    familyMemberId: uuid("family_member_id").references(
      () => familyMembers.id,
      { onDelete: "cascade" },
    ),
    tokenHash: text("token_hash").notNull(),
    /**
     * Which generation of this response link is current. The token is never
     * stored — a member's link has to be re-sendable without rotation, and this
     * is the one of the three that most resembles a credential, so plaintext at
     * rest is least acceptable here. It is derived from ("rsvp", id, version)
     * under TOKEN_SECRET; see `lib/tokens`.
     */
    tokenVersion: integer("token_version").notNull().default(1),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("rsvp_tokens_token_hash_uq").on(t.tokenHash),
    /**
     * **One live credential per member per invitation.** It is what makes
     * minting them idempotent: a re-send, or a household that gained a member
     * since the first invite, inserts on conflict do nothing rather than
     * handing one person two working links.
     *
     * Partial on both counts, and both matter. `revoked_at IS NULL` leaves
     * rotation as it was — revoke the old row, insert a new one — and
     * `family_member_id IS NOT NULL` leaves the ad-hoc household's NULL rows
     * out of it, since every one of those is a different household's.
     */
    uniqueIndex("rsvp_tokens_invitation_member_uq")
      .on(t.invitationId, t.familyMemberId)
      .where(and(isNull(t.revokedAt), isNotNull(t.familyMemberId))!),
  ],
);
