/**
 * Dev-only: puts one host, one household and one published event into the
 * local database and prints the two links a guest could arrive on. Used to
 * look at the invitation page in a browser; nothing in the test suite depends
 * on it.
 */
import { randomUUID } from "node:crypto";
import { getDb, closeDb } from "@/db/client";
import { users, families, familyMembers, events, invitations } from "@/db/schema";
import { deriveToken, hashToken } from "@/lib/tokens";

const db = getDb();
const [user] = await db
  .insert(users)
  .values({ email: `host-${Date.now()}@example.test`, displayName: "Host" })
  .returning();
const [family] = await db
  .insert(families)
  .values({ ownerId: user.id, name: "The Patels" })
  .returning();
await db.insert(familyMembers).values([
  { familyId: family.id, name: "Asha" },
  { familyId: family.id, name: "Ravi" },
]);

const eventId = randomUUID();
await db.insert(events).values({
  id: eventId,
  hostId: user.id,
  title: "Diwali at the Patels",
  description: "Food from 6, fireworks at 8. Bring nothing but yourselves.",
  location: "41 Linden Street, Oak Park",
  startsAt: new Date("2027-11-08T00:00:00Z"),
  timezone: "America/Chicago",
  rsvpDeadline: new Date("2027-11-01T05:00:00Z"),
  maxPartySize: 8,
  status: "PUBLISHED",
  generalLinkTokenVersion: 1,
  generalLinkTokenHash: hashToken(deriveToken("event-general", eventId, 1)),
});

const invitationId = randomUUID();
const invitationToken = deriveToken("invitation", invitationId, 1);
await db.insert(invitations).values({
  id: invitationId,
  eventId,
  familyId: family.id,
  tokenVersion: 1,
  tokenHash: hashToken(invitationToken),
  source: "HOST",
  lastSentAt: new Date(),
});

console.log(`invite:  http://127.0.0.1:3100/invite/${invitationToken}`);
console.log(`general: http://127.0.0.1:3100/invite/${deriveToken("event-general", eventId, 1)}`);
await closeDb();
