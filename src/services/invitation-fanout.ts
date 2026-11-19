import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { familyMembers, families, users } from "@/db/schema";
import { getEmailSender } from "@/email";
import { memberInvitationEmail, ownerInvitationEmail } from "@/email/messages";

/**
 * The family fan-out: one invitation, a message to everyone in the household.
 *
 * The rule the whole module is arranged around: **only the owner may answer**,
 * so only the owner's message may contain the response token. Every other
 * member is sent the view-only invitation link. Putting the response link in
 * every member's message would hand each of them the power to overwrite the
 * others' answer — exactly the failure the owner-only rule exists to prevent.
 *
 * The two message kinds are therefore built by two different functions from two
 * different tokens, and the only place the response token is read is the single
 * branch below that addresses the owner.
 *
 * A member without an email address is **skipped and reported**, never silently
 * dropped: the host sees the gap and can go and ask for an address.
 */

export type FanOutLink = "RESPONSE" | "INVITATION";

export interface EmailedRecipient {
  /** Null when the owner's account address is not also a household member. */
  memberId: string | null;
  name: string;
  email: string;
  /** Which credential the message carried. Exactly one recipient gets RESPONSE. */
  link: FanOutLink;
}

export interface SkippedRecipient {
  memberId: string;
  name: string;
  reason: "NO_EMAIL";
}

export interface FanOutReport {
  emailed: EmailedRecipient[];
  skipped: SkippedRecipient[];
  /** The address the response credential went to, or null if nobody holds one. */
  responseLinkSentTo: string | null;
}

export interface FanOutInput {
  eventId: string;
  eventTitle: string;
  hostId: string;
  familyId: string;
  familyName: string;
  invitationToken: string;
  responseToken: string | null;
}

const normalise = (email: string) => email.trim().toLowerCase();

/**
 * Send the household its invitation and report who was reached.
 *
 * Returns the report rather than throwing on a failed send: the host asked to
 * invite a household, and the invitation record exists either way. What they
 * need back is the truth about who heard.
 */
export async function fanOutInvitation(
  input: FanOutInput,
): Promise<FanOutReport> {
  const db = getDb();

  const [family] = await db
    .select({ ownerId: families.ownerId })
    .from(families)
    .where(eq(families.id, input.familyId))
    .limit(1);

  const [host] = await db
    .select({ displayName: users.displayName })
    .from(users)
    .where(eq(users.id, input.hostId))
    .limit(1);

  // The owner is an account, not a household member row: a family's owner may
  // or may not have listed themselves among its members.
  const owner = family?.ownerId
    ? (
        await db
          .select({ email: users.email, displayName: users.displayName })
          .from(users)
          .where(eq(users.id, family.ownerId))
          .limit(1)
      )[0]
    : undefined;

  const members = await db
    .select({
      id: familyMembers.id,
      name: familyMembers.name,
      email: familyMembers.email,
    })
    .from(familyMembers)
    .where(
      and(
        eq(familyMembers.familyId, input.familyId),
        eq(familyMembers.isActive, true),
      ),
    )
    .orderBy(asc(familyMembers.createdAt), asc(familyMembers.id));

  const sender = getEmailSender();
  const context = {
    eventTitle: input.eventTitle,
    hostName: host?.displayName ?? null,
    householdName: input.familyName,
  };
  const ownerEmail = owner?.email ? normalise(owner.email) : null;
  const ownerLabel = owner?.displayName ?? null;

  const emailed: EmailedRecipient[] = [];
  const skipped: SkippedRecipient[] = [];
  let responseLinkSentTo: string | null = null;
  let ownerMessageSent = false;

  for (const member of members) {
    const email = member.email?.trim();
    if (!email) {
      skipped.push({ memberId: member.id, name: member.name, reason: "NO_EMAIL" });
      continue;
    }

    // This member *is* the owner, and a response token exists: they, and only
    // they, get the credential that answers.
    const isOwner = ownerEmail !== null && normalise(email) === ownerEmail;
    if (isOwner && input.responseToken) {
      await sender.send(
        ownerInvitationEmail(email, input.responseToken, {
          ...context,
          recipientName: member.name,
        }),
      );
      emailed.push({
        memberId: member.id,
        name: member.name,
        email,
        link: "RESPONSE",
      });
      responseLinkSentTo = email;
      ownerMessageSent = true;
      continue;
    }

    await sender.send(
      memberInvitationEmail(email, input.invitationToken, {
        ...context,
        recipientName: member.name,
        ownerLabel,
      }),
    );
    emailed.push({
      memberId: member.id,
      name: member.name,
      email,
      link: "INVITATION",
    });
  }

  // The owner listed none of their own addresses among the members — common,
  // since a household is a list of relatives, not of accounts. They still have
  // to receive the credential, or nobody can answer for the household.
  if (!ownerMessageSent && owner?.email && input.responseToken) {
    await sender.send(
      ownerInvitationEmail(owner.email, input.responseToken, {
        ...context,
        recipientName: owner.displayName ?? "there",
      }),
    );
    emailed.push({
      memberId: null,
      name: owner.displayName ?? owner.email,
      email: owner.email,
      link: "RESPONSE",
    });
    responseLinkSentTo = owner.email;
  }

  return { emailed, skipped, responseLinkSentTo };
}
