import { randomUUID } from "node:crypto";
import { getDb } from "@/db/client";
import {
  users,
  sessions,
  families,
  familyMembers,
  events,
  invitations,
  rsvpTokens,
} from "@/db/schema";
import { deriveToken, generateToken, hashToken } from "@/lib/tokens";

/**
 * Factories insert real rows through the real client. Nothing here is a stub:
 * a test that needs a logged-in user gets a user row and a session row, and
 * sends a real bearer token that `getCurrentUser` has to look up.
 */

let counter = 0;
const unique = () => `${Date.now().toString(36)}${(counter += 1)}`;

export interface TestUser {
  id: string;
  email: string;
  /** Plaintext bearer token — only ever exists in the test process. */
  token: string;
}

export async function createUser(
  overrides: { email?: string; displayName?: string } = {},
): Promise<TestUser> {
  const email = overrides.email ?? `user-${unique()}@example.test`;
  const [user] = await getDb()
    .insert(users)
    .values({ email, displayName: overrides.displayName ?? "Test User" })
    .returning();

  const token = await createSession(user.id);
  return { id: user.id, email: user.email, token };
}

export async function createSession(
  userId: string,
  overrides: { expiresAt?: Date | null; revokedAt?: Date | null } = {},
): Promise<string> {
  const token = generateToken();
  await getDb()
    .insert(sessions)
    .values({
      userId,
      tokenHash: hashToken(token),
      expiresAt:
        overrides.expiresAt === undefined
          ? new Date(Date.now() + 60 * 60 * 1000)
          : overrides.expiresAt,
      revokedAt: overrides.revokedAt ?? null,
    });
  return token;
}

export async function createFamily(
  ownerId: string | null,
  overrides: { name?: string; isAdHoc?: boolean } = {},
) {
  const [family] = await getDb()
    .insert(families)
    .values({
      ownerId,
      name: overrides.name ?? `Household ${unique()}`,
      isAdHoc: overrides.isAdHoc ?? false,
    })
    .returning();
  return family;
}

export async function createEvent(
  hostId: string,
  overrides: Partial<typeof events.$inferInsert> = {},
) {
  // Mint the id here, exactly as `services/events` does, so the general link can
  // be derived from it before the row exists.
  const id = overrides.id ?? randomUUID();
  const version = overrides.generalLinkTokenVersion ?? 1;
  const [event] = await getDb()
    .insert(events)
    .values({
      id,
      hostId,
      // Factory rows look like API-made rows: an event always has its general
      // shareable link, so a test can exercise that path without the host API.
      generalLinkTokenVersion: version,
      generalLinkTokenHash: hashToken(
        deriveToken("event-general", id, version),
      ),
      title: overrides.title ?? `Event ${unique()}`,
      timezone: overrides.timezone ?? "America/Chicago",
      status: overrides.status ?? "PUBLISHED",
      rsvpDeadline:
        overrides.rsvpDeadline ?? new Date(Date.now() + 7 * 86_400_000),
      maxPartySize: overrides.maxPartySize ?? 10,
      ...overrides,
    })
    .returning();
  return event;
}

export async function createInvitation(
  eventId: string,
  familyId: string,
  overrides: { source?: "HOST" | "GENERAL_LINK" } = {},
) {
  const id = randomUUID();
  const token = deriveToken("invitation", id, 1);
  const [invitation] = await getDb()
    .insert(invitations)
    .values({
      id,
      eventId,
      familyId,
      tokenVersion: 1,
      tokenHash: hashToken(token),
      source: overrides.source ?? "HOST",
      lastSentAt: new Date(),
    })
    .returning();

  // The real invite path issues a response token with the invitation, so the
  // factory does too: `token` admits the bearer to view, `responseToken`
  // authorizes the owner's answer. A test that conflates them would pass here
  // and fail against the API. Neither is stored — both are derived, as the
  // services derive them, so the factory cannot drift from the real path.
  const responseTokenId = randomUUID();
  const responseToken = deriveToken("rsvp", responseTokenId, 1);
  await getDb().insert(rsvpTokens).values({
    id: responseTokenId,
    invitationId: invitation.id,
    tokenVersion: 1,
    tokenHash: hashToken(responseToken),
  });

  return { invitation, token, responseToken };
}

export async function createFamilyMember(
  familyId: string,
  overrides: { name?: string; email?: string | null; relationship?: string } = {},
) {
  const [member] = await getDb()
    .insert(familyMembers)
    .values({
      familyId,
      name: overrides.name ?? `Member ${unique()}`,
      email: overrides.email === undefined ? `member-${unique()}@example.test` : overrides.email,
      relationship: overrides.relationship ?? null,
    })
    .returning();
  return member;
}
