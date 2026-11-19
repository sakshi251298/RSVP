import { pgTable, uuid, text, timestamp, unique } from "drizzle-orm/pg-core";
import { invitations } from "./invitations";

/**
 * The response credential: it authorizes submitting and changing ONE household's
 * answer, and it is issued to the household's owner alone.
 *
 * It hangs off the invitation, not the RSVP, because the owner needs a response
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
    tokenHash: text("token_hash").notNull(),
    /**
     * Plaintext of the same token, for the same reason as the other two link
     * tokens (see events.general_link_token): the owner's response link has to
     * be re-sendable. Rotating it on every follow-up email would break the link
     * the owner already has.
     *
     * This is the one of the three that most resembles a credential, so the
     * narrower protection is the one already in the schema: it is issued to the
     * household's owner alone, and it is revocable (`revokedAt`) and rotatable
     * (a new row) without touching the invitation.
     */
    token: text("token"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [unique("rsvp_tokens_token_hash_uq").on(t.tokenHash)],
);
