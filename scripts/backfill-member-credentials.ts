/**
 * Give every already-invited household's members their response credentials.
 *
 * ## Why this is a script and not part of the migration
 *
 * A credential's stored form is `sha256(hmac(TOKEN_SECRET, "rsvp:<id>:<v>"))`.
 * SQL cannot compute it — the secret is not in the database, which is the whole
 * point of deriving tokens rather than storing them — so the KAN-44 migration
 * converts the *answers* and leaves the credentials to this.
 *
 * ## Why it is safe to run, and to run again
 *
 * `issueMemberCredentials` inserts on conflict do nothing against the partial
 * unique index on (invitation_id, family_member_id) WHERE revoked_at IS NULL.
 * So a member who already has a live credential keeps the one already sitting
 * in their inbox, and running this twice does nothing the second time.
 *
 * It sends no mail. A member who is given a credential here does not know it
 * until the host re-sends the invitation, which is deliberate: this closes the
 * gap in the data, and telling people about it is the host's decision to make.
 *
 * ## What it skips
 *
 * Revoked invitations, which should issue nothing — re-inviting the household
 * reinstates it and mints the credentials then. Ad-hoc households keep the
 * household-level credential they already have, since they have no members;
 * they are not skipped explicitly, they simply have nobody to issue to.
 *
 * `inviteFamily` also calls `issueMemberCredentials` on every invite and
 * re-send, so a deployment that never runs this still converges — one household
 * at a time, as the host touches them. This is the way to do all of them at
 * once.
 */
import { asc, isNull } from "drizzle-orm";
import { closeDb, getDb } from "../src/db/client";
import { invitations } from "../src/db/schema";
import { issueMemberCredentials } from "../src/services/member-credentials";

const db = getDb();

const rows = await db
  .select({ id: invitations.id, familyId: invitations.familyId })
  .from(invitations)
  .where(isNull(invitations.revokedAt))
  .orderBy(asc(invitations.createdAt), asc(invitations.id));

let issued = 0;
let householdsTouched = 0;

for (const invitation of rows) {
  const credentials = await issueMemberCredentials(
    invitation.id,
    invitation.familyId,
  );
  if (credentials.length > 0) {
    householdsTouched += 1;
    issued += credentials.length;
  }
}

console.log(
  `${rows.length} live invitation(s) checked; ` +
    `${householdsTouched} household(s) now hold ${issued} member credential(s) in total.`,
);
console.log(
  "No mail was sent. Re-invite a household from the host screen to deliver its links.",
);

await closeDb();
