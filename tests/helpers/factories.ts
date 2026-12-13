import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { issueMemberCredentials } from "@/services/member-credentials";
import {
  users,
  sessions,
  families,
  familyMembers,
  events,
  invitations,
  rsvpTokens,
  rsvps,
  rsvpAttendance,
  type UserRole,
} from "@/db/schema";
import { deriveToken, generateToken, hashToken } from "@/lib/tokens";
import { householdStatus } from "@/domain/headcount";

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
  role: UserRole;
  /** Plaintext bearer token — only ever exists in the test process. */
  token: string;
}

/**
 * A factory user is a **verified** account unless the test says otherwise.
 *
 * That is the default because it is what every existing test means by "a
 * signed-in host": somebody who has had the account long enough to be using
 * it. The alternative default — unverified — would make the verification gate
 * the subject of every test in the suite that happens to create an event, so a
 * test about headcounts would fail with a 403 about email addresses.
 *
 * `verified: false` is the opposite claim, made explicitly, by the tests that
 * are about the gate.
 *
 * It is also a **USER** unless the test says otherwise, for the same reason
 * and a sharper one: the role every existing test means by "a signed-in host"
 * is USER, and a factory that quietly handed out anything else would make the
 * whole suite's ownership assertions prove less than they appear to. `role:
 * "ADMIN"` is a claim a test makes out loud.
 */
export async function createUser(
  overrides: {
    email?: string;
    displayName?: string;
    verified?: boolean;
    role?: UserRole;
  } = {},
): Promise<TestUser> {
  const email = overrides.email ?? `user-${unique()}@example.test`;
  const [user] = await getDb()
    .insert(users)
    .values({
      email,
      displayName: overrides.displayName ?? "Test User",
      role: overrides.role ?? "USER",
      emailVerifiedAt: overrides.verified === false ? null : new Date(),
    })
    .returning();

  const token = await createSession(user.id);
  return { id: user.id, email: user.email, role: user.role, token };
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

/**
 * An invitation, with the credentials the real invite path issues alongside it.
 *
 * `token` admits the bearer to **view**. The things that can answer are
 * per-member since KAN-44, so the factory mints one credential per active
 * member exactly as `inviteFamily` does — a test that conflated the view link
 * with a credential would pass here and fail against the API.
 *
 * `responseToken` is the credential that may answer **for the household**: the
 * main member's for a listed household, and the household's own for an ad-hoc
 * one, which has no members. It is null for a household nobody is in yet,
 * because there is nobody to hold one. Nothing is stored — every token is
 * derived, as the services derive them, so the factory cannot drift.
 */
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

  const memberLinks = await issueMemberCredentials(invitation.id, familyId);

  /**
   * Only an **ad-hoc** household gets the household-level credential, because
   * only an ad-hoc household has nobody to attend: the answer is a number and
   * the credential is the household's.
   *
   * A listed household nobody is in yet gets nothing, and `responseToken` is
   * null. That is the real rule and not a gap in the factory — there is no
   * member to send a link to, and the host does not get one in their place.
   * A test that needs an answer needs a member.
   */
  let householdToken: string | null = null;
  const [family] = await getDb()
    .select({ isAdHoc: families.isAdHoc })
    .from(families)
    .where(eq(families.id, familyId))
    .limit(1);
  if (family?.isAdHoc) {
    const householdTokenId = randomUUID();
    householdToken = deriveToken("rsvp", householdTokenId, 1);
    await getDb().insert(rsvpTokens).values({
      id: householdTokenId,
      invitationId: invitation.id,
      tokenVersion: 1,
      tokenHash: hashToken(householdToken),
    });
  }

  const primary = memberLinks.find((m) => m.isPrimary) ?? memberLinks[0];

  return {
    invitation,
    token,
    memberLinks,
    /** By member id, for a test that needs one particular person's link. */
    linkFor: (memberId: string) =>
      memberLinks.find((m) => m.memberId === memberId)?.responseToken ?? null,
    responseToken: primary?.responseToken ?? householdToken,
  };
}

/**
 * A member of a household, created the way `addMember` creates one — including
 * the rule that matters most here: **the first member added is the household's
 * main member**, and is therefore the one whose credential can answer for the
 * rest. A factory that left every member ordinary would make the whole suite's
 * authority assertions prove less than they appear to.
 *
 * `isPrimary` is a claim a test makes out loud when it wants a different
 * arrangement than "first one added".
 */
export async function createFamilyMember(
  familyId: string,
  overrides: {
    name?: string;
    email?: string | null;
    relationship?: string;
    /** A number, for the household rows that show one. */
    phone?: string | null;
    /**
     * Retired rather than deleted. `removeMember` sets this when an answer
     * already names the member, and the household page renders that row
     * differently — so the accessibility audit can reach that state without
     * staging an event, an invitation and an answer to get there.
     */
    isActive?: boolean;
    isPrimary?: boolean;
  } = {},
) {
  const primary =
    overrides.isPrimary ??
    (
      await getDb()
        .select({ id: familyMembers.id })
        .from(familyMembers)
        .where(
          and(
            eq(familyMembers.familyId, familyId),
            eq(familyMembers.isPrimary, true),
          ),
        )
        .limit(1)
    ).length === 0;

  const [member] = await getDb()
    .insert(familyMembers)
    .values({
      familyId,
      name: overrides.name ?? `Member ${unique()}`,
      email: overrides.email === undefined ? `member-${unique()}@example.test` : overrides.email,
      relationship: overrides.relationship ?? null,
      phone: overrides.phone ?? null,
      isActive: overrides.isActive ?? true,
      isPrimary: primary,
    })
    .returning();
  return member;
}

/**
 * A household's answer, written directly.
 *
 * The submission *rules* are tested through the public endpoint, which is where
 * they live. The reminder sweep is not about those rules: it needs a set of
 * households that have already answered, with a start time three days out, and
 * going through the endpoint for each one would drag a deadline, a rate limiter
 * and a response token into a test about who gets reminded.
 */
/**
 * A household's answer, in either shape.
 *
 * Pass `attendance` and the row is a **listed household's**: `PER_MEMBER`, no
 * party size, one `rsvp_attendance` row per person, and the envelope's status
 * derived from them exactly as the write path derives it. Leave it out and the
 * row is an unlisted guest's: `PARTY_SIZE`, with a number.
 *
 * The distinction is not cosmetic. A listed household carrying a party size and
 * no attendance rows cannot happen in production, and a test that staged one
 * would be asserting against a state the product does not reach.
 */
export async function createRsvp(
  eventId: string,
  familyId: string,
  invitationId: string,
  overrides: {
    status?: "YES" | "NO" | "MAYBE";
    partySize?: number | null;
    attendance?: { memberId: string; status: "YES" | "NO" | "MAYBE" }[];
  } = {},
) {
  const perMember = overrides.attendance;
  const derived = perMember
    ? (householdStatus({
        shape: "PER_MEMBER",
        attendance: perMember.map((a) => a.status),
      }) ?? "NO")
    : (overrides.status ?? "YES");

  const [rsvp] = await getDb()
    .insert(rsvps)
    .values({
      eventId,
      familyId,
      invitationId,
      status: overrides.status ?? derived,
      answerShape: perMember ? "PER_MEMBER" : "PARTY_SIZE",
      partySize: perMember
        ? null
        : overrides.partySize === undefined
          ? 2
          : overrides.partySize,
    })
    .returning();

  if (perMember && perMember.length > 0) {
    await getDb()
      .insert(rsvpAttendance)
      .values(
        perMember.map((answer) => ({
          eventId,
          familyMemberId: answer.memberId,
          rsvpId: rsvp.id,
          status: answer.status,
        })),
      );
  }

  return rsvp;
}
