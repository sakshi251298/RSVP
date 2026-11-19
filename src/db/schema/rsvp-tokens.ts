import {
  pgTable,
  uuid,
  text,
  integer,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";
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
     * Which generation of this response link is current. The token is never
     * stored — the owner's link has to be re-sendable without rotation, and this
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
  (t) => [unique("rsvp_tokens_token_hash_uq").on(t.tokenHash)],
);
