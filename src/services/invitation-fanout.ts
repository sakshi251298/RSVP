import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { familyMembers, families, users } from "@/db/schema";
import { EmailSendError, getEmailSender } from "@/email";
import { memberInvitationEmail, ownerInvitationEmail } from "@/email/messages";
import type { EmailMessage } from "@/email/port";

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
 * dropped: the host sees the gap and can go and ask for an address. The same is
 * true of a message the provider refuses — one bad address does not cost the
 * rest of the household its invitation, and the host is told which one failed
 * and whether trying again could help.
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

/**
 * Why somebody in the household did not get the message.
 *
 * `NO_EMAIL` is a gap in the data the host can close by asking for an address.
 * `SEND_FAILED` is the provider refusing a message that was addressed
 * correctly, and it only became reachable when a real transport went in behind
 * the port — the fake in the suite cannot fail. They are different actions for
 * the host, so they are different reasons.
 */
export type SkipReason = "NO_EMAIL" | "SEND_FAILED";

export interface SkippedRecipient {
  /** Null when the owner's account address is not also a household member. */
  memberId: string | null;
  name: string;
  reason: SkipReason;
  /** The address that was refused. Absent when there was none to try. */
  email?: string;
  /**
   * For SEND_FAILED: whether re-inviting could plausibly work. A provider
   * outage is worth retrying; a malformed address never will be, and telling
   * the host which is which is the only thing they can act on.
   */
  retryable?: boolean;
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

  /**
   * Send one message and say whether it left.
   *
   * The fan-out is a loop over a household, so a throw from the middle of it
   * would abandon everyone after the failure *and* discard the report of
   * everyone before — the host would get a 500 naming nobody, having had some
   * of their invitations delivered. So a refused send becomes a reported
   * skip, exactly like a member with no address.
   *
   * What is deliberately not done here: retrying. The adapter already says
   * whether a retry could help, and that answer is passed to the host, who can
   * re-invite. A sweep that retries on their behalf is KAN-30's business.
   */
  async function deliver(
    message: EmailMessage,
    recipient: { memberId: string | null; name: string },
  ): Promise<boolean> {
    try {
      await sender.send(message);
      return true;
    } catch (error) {
      skipped.push({
        memberId: recipient.memberId,
        name: recipient.name,
        reason: "SEND_FAILED",
        email: message.to,
        retryable: error instanceof EmailSendError ? error.retryable : true,
      });
      return false;
    }
  }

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
      const sent = await deliver(
        ownerInvitationEmail(email, input.responseToken, {
          ...context,
          recipientName: member.name,
        }),
        { memberId: member.id, name: member.name },
      );
      // The owner's message is the one carrying the credential that answers.
      // If it did not go, nobody holds it, and `responseLinkSentTo` must not
      // claim otherwise — but the message was addressed, so it is not resent
      // to the same owner from the fallback below either.
      ownerMessageSent = true;
      if (!sent) continue;
      emailed.push({
        memberId: member.id,
        name: member.name,
        email,
        link: "RESPONSE",
      });
      responseLinkSentTo = email;
      continue;
    }

    const sent = await deliver(
      memberInvitationEmail(email, input.invitationToken, {
        ...context,
        recipientName: member.name,
        ownerLabel,
      }),
      { memberId: member.id, name: member.name },
    );
    if (!sent) continue;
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
    const name = owner.displayName ?? owner.email;
    const sent = await deliver(
      ownerInvitationEmail(owner.email, input.responseToken, {
        ...context,
        recipientName: owner.displayName ?? "there",
      }),
      { memberId: null, name },
    );
    if (sent) {
      emailed.push({
        memberId: null,
        name,
        email: owner.email,
        link: "RESPONSE",
      });
      responseLinkSentTo = owner.email;
    }
  }

  return { emailed, skipped, responseLinkSentTo };
}
